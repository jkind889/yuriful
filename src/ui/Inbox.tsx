import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ClipboardEvent as ReactClipboardEvent, DragEvent as ReactDragEvent, KeyboardEvent as ReactKeyboardEvent } from 'react'
import { captureOf, groupsOf, kindOf, nameOf, refusalOf, safeHref, siteOf, whenOf } from '../model/inbox.ts'
import type { Capture, InboxGroup, InboxItem, InboxVideo } from '../model/inbox.ts'
import { captureCardId } from '../model/inboxPlacement.ts'
import type { StoredAsset } from '../model/types.ts'
import { imageFileName } from '../model/vaultNames.ts'
import { formatDuration, isVideoFile, probeAndExtractVideo, type ProbedVideo } from '../editor/videoMedia.ts'
import { startFolderLink } from '../persistence/liveClient.ts'
import { NEW_BOARD, VAULT_HEADER, type ImageUpload } from '../persistence/vaultApi.ts'
import { CloseIcon, ImageIcon, StashIcon } from './icons.tsx'
import './inbox.css'

/**
 * Stash (agent canvas Slice 12, rules 77 to 78, I1 and I2 in docs/agent-canvas-spec.md): a tray
 * beside the toolbar and a full contact sheet shared by every board. It reads
 * `GET /api/stash` on board open and while shown, captures words, links, pictures and videos, and hands a capture to `place`
 * when it is dragged onto the canvas or placed in the middle of the view. Unsent words stay in this tab.
 */

/** How often an open Stash asks again, for captures from files, agents and other devices. */
export const INBOX_POLL_MS = 4000

/** The drag type of a capture leaving the tray; nothing else is put on the drag, so no text or address drops. */
export const INBOX_DRAG_TYPE = 'application/x-yuriful-inbox'

const UNREACHABLE = 'Could not reach Yuriful.'
type PreparedVideo = Omit<ProbedVideo, 'posterTimeSec'>

export interface InboxProps {
  vault?: string
  inboxSignal?: number
  onClose: () => void
  /** The board list: the full shelf alone, nothing to place on. */
  boardOnly?: boolean
  /** Whether the open board takes a capture now. */
  canPlace: boolean
  /** Places a capture: at `client` (screen coordinates) when dropped, in the middle of the view otherwise. Null when placed, else why not. */
  place: (item: InboxItem, client?: { x: number; y: number }, fetchVideo?: () => Promise<PreparedVideo>) => Promise<string | null>
  /** Saved boards are checked by the server. Include unsaved Undo/Redo in this tab, too. */
  board?: string
  placed?: ReadonlySet<string>
  preview?: (at?: { clientX: number; clientY: number }) => void
}

type Fetch = typeof fetch

const headersOf = (vault: string | undefined, json = false): Record<string, string> => ({
  Accept: 'application/json',
  ...(json && { 'Content-Type': 'application/json' }),
  ...(vault !== undefined && { [VAULT_HEADER]: vault }),
})

interface InboxAnswer {
  items: InboxItem[]
  warnings: string[]
}

/** The waiting captures, or null when there was no answer that could be read. */
export async function loadInbox(vault: string | undefined, board?: string, signal?: AbortSignal, fetchFn: Fetch = (input, init) => globalThis.fetch(input, init)): Promise<InboxAnswer | null> {
  try {
    const res = await fetchFn('/api/stash' + (board ? '?board=' + encodeURIComponent(board) : ''), { headers: headersOf(vault), cache: 'no-store', signal })
    if (!res.ok) return null
    const body = (await res.json()) as { ok?: unknown; items?: unknown; warnings?: unknown } | null
    if (body?.ok !== true || !Array.isArray(body.items)) return null
    return { items: body.items as InboxItem[], warnings: Array.isArray(body.warnings) ? body.warnings.filter((w): w is string => typeof w === 'string') : [] }
  } catch {
    return null
  }
}

/** Sends one capture; the captured item, or why it was not kept. */
export async function sendCapture(capture: Capture | File, vault: string | undefined, fetchFn: Fetch = (input, init) => globalThis.fetch(input, init)): Promise<{ item: InboxItem } | { refused: string }> {
  let res: Response
  try {
    if (capture instanceof File) {
      const type = capture.type.split(';')[0]?.trim().toLowerCase() || (/\.webm$/i.test(capture.name) ? 'video/webm' : 'video/mp4')
      res = await fetchFn('/api/stash/video', {
        method: 'POST', body: capture, cache: 'no-store',
        headers: { ...headersOf(vault), 'Content-Type': type, 'X-Yuriful-Name': encodeURIComponent(capture.name) },
      })
    } else {
      res = await fetchFn('/api/stash', { method: 'POST', headers: headersOf(vault, true), cache: 'no-store', body: JSON.stringify({ action: 'capture', ...capture }) })
    }
  } catch {
    return { refused: UNREACHABLE }
  }
  const body = (await res.json().catch(() => null)) as { ok?: unknown; item?: InboxItem; detail?: unknown } | null
  if (res.ok && body?.ok === true && body.item) return { item: body.item }
  return { refused: typeof body?.detail === 'string' && body.detail ? body.detail : UNREACHABLE }
}

/** A file's bytes as base64, without the `data:` prefix. */
function base64Of(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const url = String(reader.result)
      resolve(url.slice(url.indexOf(',') + 1))
    }
    reader.onerror = () => reject(reader.error ?? Error('unreadable'))
    reader.readAsDataURL(file)
  })
}

class MissingStill extends Error {}

// The asset route takes filenames, not ids. Use the names written by frameAsset and the
// vault's own filename rules. Browsers without a WebP encoder produce PNG stills.
async function readStill(video: InboxVideo, id: string, suffix: string, vault?: string): Promise<StoredAsset> {
  const stem = video.name.replace(/\.[^.]*$/, '') || 'video'
  for (const ext of ['webp', 'png']) {
    const asset = { id, name: `${stem}-${suffix}.${ext}`, type: 'image/' + ext }
    const res = await fetch('/api/assets/' + encodeURIComponent(imageFileName(asset)), { headers: headersOf(vault) })
    if (res.ok) return { ...asset, bytes: await res.arrayBuffer() }
    if (res.status !== 404) throw Error('Could not load this frame.')
  }
  throw new MissingStill()
}

async function readVideo(id: string, vault?: string) {
  const res = await fetch('/api/stash/video/' + encodeURIComponent(id), { headers: headersOf(vault) })
  if (!res.ok) throw Error('Could not load this video.')
  return res.blob()
}

async function extractVideo(id: string, video: InboxVideo, vault?: string, file?: File) {
  const result = await probeAndExtractVideo(file ?? await readVideo(id, vault), video.name)
  const { poster, keyframes, sourceWidth: width, sourceHeight: height, durationSec } = result
  // Some playable WebM files have no finite duration. The metadata route requires
  // one. Place can still use these stills and let the board save store them.
  if (!durationSec) return { result, meta: null }
  const stills = [poster, ...keyframes]
  const ids = stills.map(asset => asset.id)
  for (const asset of stills) {
    const upload: ImageUpload = { name: asset.name, type: asset.type, base: null, ids }
    const res = await fetch(`/api/assets/${encodeURIComponent(asset.id)}?board=${NEW_BOARD}`, {
      method: 'PUT', headers: { ...headersOf(vault), 'Content-Type': 'application/octet-stream' },
      body: new Blob([JSON.stringify(upload) + '\n', asset.bytes]),
    })
    if (!res.ok || !(await res.json()).ok) throw Error('Could not save this frame.')
  }
  const meta = { posterAsset: poster.id, keyframeAssets: keyframes.map(k => k.id), width, height, durationSec }
  const saved = await fetch('/api/stash', {
    method: 'POST', headers: headersOf(vault, true), body: JSON.stringify({ action: 'video-meta', id, ...meta }),
  })
  const reply = saved.ok ? await saved.json().catch(() => null) : null
  if (!reply?.ok) throw Error('Could not save the video preview.')
  const serverVideo = reply.item?.video as InboxVideo | undefined
  if (serverVideo?.posterAsset && serverVideo.posterAsset !== poster.id && serverVideo.width && serverVideo.height) {
    // Another tab or propose_capture saved stills first: adopt its canonical stills so placement matches.
    const canonical: InboxVideo = { ...video, ...serverVideo }
    try {
      const [canonPoster, ...canonFrames] = await Promise.all([
        readStill(canonical, serverVideo.posterAsset, 'poster', vault),
        ...(serverVideo.keyframeAssets ?? []).map((asset, i) => readStill(canonical, asset, 'kf' + (i + 1), vault)),
      ])
      return {
        result: {
          sourceWidth: serverVideo.width, sourceHeight: serverVideo.height,
          ...(serverVideo.durationSec !== undefined && { durationSec: serverVideo.durationSec }),
          posterTimeSec: result.posterTimeSec, poster: canonPoster, keyframes: canonFrames,
        },
        meta: {
          posterAsset: serverVideo.posterAsset,
          keyframeAssets: serverVideo.keyframeAssets ?? [],
          width: serverVideo.width,
          height: serverVideo.height,
          durationSec: serverVideo.durationSec ?? durationSec,
        },
      }
    } catch {
      return { result, meta: { posterAsset: serverVideo.posterAsset, keyframeAssets: serverVideo.keyframeAssets ?? [], width: serverVideo.width, height: serverVideo.height, durationSec: serverVideo.durationSec ?? durationSec } }
    }
  }
  return { result, meta }
}

/** One background decoder per Stash. Place can jump the queue or join a running extraction.
 * Keep only the ids and dimensions after completion, never a Stash full of decoded clips. */
function inboxVideos(vault: string | undefined, updated: (id: string, video: InboxVideo) => void) {
  const attempted = new Set<string>()
  const running = new Map<string, Promise<PreparedVideo>>()
  const completed = new Map<string, InboxVideo>()
  let queue = Promise.resolve()

  async function prepare(id: string, video: InboxVideo, file?: File): Promise<PreparedVideo> {
    const pending = running.get(id)
    if (pending) return pending
    const current = completed.get(id) ?? video
    const { posterAsset, keyframeAssets, width, height, durationSec } = current
    if (posterAsset && keyframeAssets?.length && width && height && durationSec) {
      const check = await fetch('/api/stash/video/' + encodeURIComponent(id), { method: 'HEAD', headers: headersOf(vault) })
      if (!check.ok) throw Error('Could not load this video.')
      try {
        const [poster, ...keyframes] = await Promise.all([
          readStill(current, posterAsset, 'poster', vault),
          ...keyframeAssets.map((asset, i) => readStill(current, asset, 'kf' + (i + 1), vault)),
        ])
        return { sourceWidth: width, sourceHeight: height, durationSec, poster, keyframes }
      } catch (error) {
        if (!(error instanceof MissingStill)) throw error
        // A different client may have named its stills differently. Make new ones for
        // the board without overwriting the originals or the capture's metadata.
        return probeAndExtractVideo(await readVideo(id, vault), video.name)
      }
    }
    attempted.add(id)
    const work = extractVideo(id, video, vault, file).then(({ result, meta }) => {
      if (!meta) return result
      const ready = { ...video, ...meta }
      completed.set(id, ready)
      updated(id, ready)
      return result
    }).finally(() => running.delete(id))
    running.set(id, work)
    return work
  }

  function scan(items: readonly InboxItem[], file?: File) {
    for (const { id, video } of items) {
      if (!video) continue
      if (video.posterAsset && video.keyframeAssets?.length) {
        completed.set(id, video)
        continue
      }
      if (attempted.has(id) || completed.has(id)) continue
      attempted.add(id)
      queue = queue.then(async () => {
        if (completed.has(id) || running.has(id)) return
        // All open boards hear the same capture. Let one tab generate its stills.
        if (navigator.locks) {
          await navigator.locks.request('yuriful.inbox.' + id, { ifAvailable: true }, async lock => {
            if (!lock) attempted.delete(id)
            else await prepare(id, video, file)
          })
        } else await prepare(id, video, file)
      }).catch(() => { /* An unreadable clip keeps its badge. Only an explicit Place retries. */ })
    }
  }
  return { prepare, scan }
}

const pictureKey = (item: InboxItem) => {
  const asset = item.video?.posterAsset ?? item.image?.asset
  return asset ? `${item.id}\n${asset}` : null
}

/**
 * The pictures of the captures shown, fetched with the folder's key and kept as object addresses while they
 * are listed. A picture that cannot be fetched is `failed`.
 */
function usePictures(items: readonly InboxItem[] | null, vault: string | undefined): ReadonlyMap<string, string> {
  const [pictures, setPictures] = useState<ReadonlyMap<string, string>>(() => new Map())
  const held = useRef(new Map<string, string>())
  const asked = useRef(new Set<string>())

  useEffect(() => {
    if (!items) return
    const wanted = new Map<string, InboxItem>()
    for (const item of items) {
      const key = pictureKey(item)
      if (key) wanted.set(key, item)
    }
    // Pictures no longer listed are let go.
    let dropped = false
    for (const [key, url] of held.current) {
      if (wanted.has(key)) continue
      if (url !== 'failed') URL.revokeObjectURL(url)
      held.current.delete(key)
      asked.current.delete(key)
      dropped = true
    }
    if (dropped) setPictures(new Map(held.current))
    for (const [key, item] of wanted) {
      if (asked.current.has(key)) continue
      asked.current.add(key)
      void (async () => {
        let url = 'failed'
        try {
          if (item.video?.posterAsset) {
            const still = await readStill(item.video, item.video.posterAsset, 'poster', vault)
            url = URL.createObjectURL(new Blob([still.bytes], { type: still.type }))
          } else {
            const res = await fetch(`/api/stash/image/${encodeURIComponent(item.id)}`, { headers: vault !== undefined ? { [VAULT_HEADER]: vault } : {}, cache: 'no-store' })
            if (res.ok) url = URL.createObjectURL(await res.blob())
          }
        } catch {
          // stays failed
        }
        if (!asked.current.has(key)) {
          if (url !== 'failed') URL.revokeObjectURL(url)
          return
        }
        if (held.current.has(key)) {
          if (url !== 'failed') URL.revokeObjectURL(url)
          return
        }
        held.current.set(key, url)
        setPictures(new Map(held.current))
      })()
    }
  }, [items, vault])

  useEffect(() => {
    const own = held.current
    const pending = asked.current
    return () => {
      for (const url of own.values()) if (url !== 'failed') URL.revokeObjectURL(url)
      own.clear()
      pending.clear()
    }
  }, [])

  return pictures
}

/** A board checks once for unprocessed clips even with the tray closed. Only a visible
 * Stash polls for folder drops. Live notifications can arrive in either state. */
function useInboxItems(open: boolean, { inboxSignal, boardOnly, vault, board }: InboxProps) {
  const [items, setItems] = useState<InboxItem[] | null>(null)
  const [warnings, setWarnings] = useState<string[]>([])
  const [failed, setFailed] = useState(false)
  const pending = useRef<AbortController | null>(null)
  const videos = useMemo(() => inboxVideos(vault, (id, video) => {
    setItems(list => list?.map(item => item.id === id ? { ...item, video } : item) ?? null)
  }), [vault])

  const load = useCallback(async () => {
    pending.current?.abort()
    const ask = new AbortController()
    pending.current = ask
    const answer = await loadInbox(vault, board, ask.signal)
    if (ask.signal.aborted) return
    pending.current = null
    if (!answer) {
      setFailed(true)
      return
    }
    setFailed(false)
    setItems(answer.items)
    setWarnings(answer.warnings)
    videos.scan(answer.items)
  }, [vault, board, videos])

  // A standalone shelf or a new, unsaved board has no live link to borrow.
  const hasLink = !!board || (boardOnly && inboxSignal !== undefined)
  useEffect(() => {
    if (!open || hasLink) return
    return startFolderLink(vault, { onInbox: () => void load() }).close
  }, [hasLink, load, open, vault])

  // Asked at once on opening, then every few seconds while the tab is shown.
  useEffect(() => {
    if (boardOnly && !open) return
    const now = setTimeout(() => void load(), 0)
    const tick = open ? setInterval(() => {
      if (document.visibilityState === 'visible' && !pending.current) void load()
    }, INBOX_POLL_MS) : undefined
    const back = () => {
      if (document.visibilityState === 'visible') void load()
    }
    if (open) document.addEventListener('visibilitychange', back)
    return () => {
      clearTimeout(now)
      clearInterval(tick)
      document.removeEventListener('visibilitychange', back)
      pending.current?.abort()
    }
  }, [load, inboxSignal, open, boardOnly])

  return { items, warnings, failed, videos, load }
}

const isFileDrag = (dt: DataTransfer | null) => !!dt && Array.from(dt.types).includes('Files')
const isInboxDrag = (dt: DataTransfer | null) => !!dt && Array.from(dt.types).includes(INBOX_DRAG_TYPE) && !isFileDrag(dt)

// Input and pending writes outlive the tray. Polling and picture URLs only live while it is open.
function useCaptures(vault: string | undefined, { videos, load }: ReturnType<typeof useInboxItems>) {
  const [draft, setDraft] = useState({ words: '', waiting: [] as string[] })
  const [sending, setSending] = useState(0)
  const [said, setSaid] = useState<string | null>(null)
  const dirty = !!(draft.words.trim() || draft.waiting.length || sending)
  useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  const capture = useCallback(async (value: Capture | File, original?: string) => {
    setSending(n => n + 1)
    const answer = await sendCapture(value, vault)
    setSending(n => n - 1)
    if ('item' in answer) {
      if (value instanceof File) videos.scan([answer.item], value)
      void load()
      return
    }
    setSaid(answer.refused)
    if (original) setDraft(now => now.words
      ? { ...now, waiting: [...now.waiting, original] }
      : { ...now, words: original })
  }, [vault, videos, load])
  return { draft, setDraft, sending, said, setSaid, capture }
}

export function StashToggle({ open, toggle }: { open: boolean; toggle: () => void }) {
  return (
    <button type="button" className={`text-btn stash-toggle${open ? ' on' : ''}`} aria-expanded={open}
      onKeyDown={e => { if (e.key === ' ') e.stopPropagation() }} onClick={toggle}>
      <StashIcon /><span>Stash</span>
    </button>
  )
}

export { Inbox as Stash }

export function Inbox({ open, ...props }: InboxProps & { open: boolean }) {
  const inbox = useInboxItems(open, props)
  const captures = useCaptures(props.vault, inbox)
  return open ? <InboxView {...props} inbox={inbox} captures={captures} /> : null
}

function InboxView({ vault, onClose, boardOnly = false, canPlace, place, placed, preview, captures, inbox }: InboxProps & {
  captures: ReturnType<typeof useCaptures>
  inbox: ReturnType<typeof useInboxItems>
}) {
  const [chosenView, setView] = useState<'tray' | 'board'>('tray')
  const view = boardOnly ? 'board' : chosenView
  const { draft: { words, waiting }, setDraft, sending, said, setSaid, capture } = captures
  const { items: all, warnings, failed, videos } = inbox
  const items = useMemo(() => all?.filter(item => !placed?.has(captureCardId(item.id))) ?? null, [all, placed])
  const pictures = usePictures(items, vault)
  const groups = useMemo(() => groupsOf(items ?? []), [items])
  const count = groups.reduce((n, g) => n + g.items.length, 0)

  const [placing, setPlacing] = useState<ReadonlySet<string>>(() => new Set())
  const [dragging, setDragging] = useState<string | null>(null)
  const [fileOver, setFileOver] = useState(false)
  const root = useRef<HTMLElement>(null)
  const filePicker = useRef<HTMLInputElement>(null)
  const typed = useRef<HTMLTextAreaElement>(null)

  const placingNow = useRef(new Set<string>())
  const placeable = canPlace && !boardOnly
  const run = useRef({ items, placeable, place, preview })
  useEffect(() => {
    run.current = { items, placeable, place, preview }
  })

  const placeItem = useCallback(async (item: InboxItem, client?: { x: number; y: number }) => {
    const { placeable: may, place: put } = run.current
    if (!may || placingNow.current.has(item.id)) return
    placingNow.current.add(item.id)
    setPlacing(new Set(placingNow.current))
    setSaid(null)
    let refused: string | null
    try {
      const { id, video } = item
      refused = await put(item, client, video ? () => videos.prepare(id, video) : undefined)
    } catch {
      refused = `Could not place ${nameOf(item)}.`
    }
    placingNow.current.delete(item.id)
    setPlacing(new Set(placingNow.current))
    if (refused === null) {
      setView('tray')
      if (document.activeElement instanceof HTMLElement && root.current?.contains(document.activeElement)) document.activeElement.blur()
    } else setSaid(refused)
  }, [setSaid, videos])

  // I1: a capture dragged onto the canvas is placed where it is dropped. Only this drag type is taken, so the
  // canvas never receives it as an address or words; dropped files stay with the canvas's own drop.
  useEffect(() => {
    if (boardOnly) return
    const host = document.querySelector<HTMLElement>('.canvas-host')
    if (!host) return
    const over = (e: DragEvent) => {
      if (!isInboxDrag(e.dataTransfer)) return
      e.preventDefault()
      if (run.current.placeable) run.current.preview?.(e)
      if (e.dataTransfer) e.dataTransfer.dropEffect = run.current.placeable ? 'copy' : 'none'
    }
    const drop = (e: DragEvent) => {
      if (!isInboxDrag(e.dataTransfer)) return
      e.preventDefault()
      e.stopPropagation()
      setDragging(null)
      run.current.preview?.()
      const id = e.dataTransfer?.getData(INBOX_DRAG_TYPE)
      const item = run.current.items?.find((i) => i.id === id)
      if (item) void placeItem(item, { x: e.clientX, y: e.clientY })
    }
    const clear = () => run.current.preview?.()
    host.addEventListener('dragleave', clear)
    window.addEventListener('dragend', clear)
    host.addEventListener('dragenter', over)
    host.addEventListener('dragover', over)
    host.addEventListener('drop', drop)
    return () => {
      clear()
      host.removeEventListener('dragleave', clear)
      window.removeEventListener('dragend', clear)
      host.removeEventListener('dragenter', over)
      host.removeEventListener('dragover', over)
      host.removeEventListener('drop', drop)
    }
  }, [boardOnly, placeItem])

  // A drag that ends anywhere, is cancelled with Escape, or leaves with the window, is over.
  useEffect(() => {
    if (dragging === null) return
    const end = () => setDragging(null)
    window.addEventListener('dragend', end, true)
    window.addEventListener('blur', end)
    return () => {
      window.removeEventListener('dragend', end, true)
      window.removeEventListener('blur', end)
    }
  }, [dragging])

  const captureFiles = useCallback(
    async (files: readonly File[]) => {
      setSaid(null)
      const refusals: string[] = []
      for (const file of files) {
        const refused = refusalOf(file)
        if (refused) {
          refusals.push(refused)
          continue
        }
        if (isVideoFile(file)) {
          await capture(file)
          continue
        }
        let base64: string
        try {
          base64 = await base64Of(file)
        } catch {
          refusals.push(`Could not read ${file.name}.`)
          continue
        }
        await capture({ image: { name: file.name || 'Pasted picture', base64 } })
      }
      if (refusals.length > 0) setSaid(refusals.join(' '))
    },
    [capture, setSaid],
  )

  const submitWords = () => {
    const c = captureOf(words)
    if (!c) return
    setSaid(null)
    setDraft(now => ({ ...now, words: '' }))
    void capture(c, words)
  }

  // Files dropped on the shelf are captured here and never reach the canvas's drop underneath, which listens
  // on the workspace before React would see the event.
  useEffect(() => {
    const el = root.current
    if (!el) return
    let depth = 0
    const enter = (e: DragEvent) => {
      if (!isFileDrag(e.dataTransfer)) return
      e.preventDefault()
      e.stopPropagation()
      depth++
      setFileOver(true)
    }
    const over = (e: DragEvent) => {
      if (!isFileDrag(e.dataTransfer)) return
      e.preventDefault()
      e.stopPropagation()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    }
    const leave = (e: DragEvent) => {
      if (!isFileDrag(e.dataTransfer)) return
      e.stopPropagation()
      depth = Math.max(0, depth - 1)
      if (depth === 0) setFileOver(false)
    }
    const drop = (e: DragEvent) => {
      if (!isFileDrag(e.dataTransfer)) return
      e.preventDefault()
      e.stopPropagation()
      depth = 0
      setFileOver(false)
      void captureFiles(Array.from(e.dataTransfer?.files ?? []))
    }
    const reset = () => {
      depth = 0
      setFileOver(false)
    }
    el.addEventListener('dragenter', enter)
    el.addEventListener('dragover', over)
    el.addEventListener('dragleave', leave)
    el.addEventListener('drop', drop)
    window.addEventListener('dragend', reset)
    window.addEventListener('blur', reset)
    return () => {
      el.removeEventListener('dragenter', enter)
      el.removeEventListener('dragover', over)
      el.removeEventListener('dragleave', leave)
      el.removeEventListener('drop', drop)
      window.removeEventListener('dragend', reset)
      window.removeEventListener('blur', reset)
    }
  }, [captureFiles, view])

  // When Stash covers the canvas, a selection underneath it must not receive
  // Delete or paste. Tab can focus the browser itself, leaving the page body active.
  useLayoutEffect(() => {
    const panel = root.current
    if (!panel || view !== 'board') return
    const hidden: HTMLElement[] = []
    for (let el: HTMLElement | null = panel; el && !el.classList.contains('app'); el = el.parentElement) {
      for (const sibling of el.parentElement?.children ?? []) {
        if (sibling !== el && sibling instanceof HTMLElement && !sibling.inert) {
          sibling.setAttribute('inert', '')
          hidden.push(sibling)
        }
      }
    }
    panel.focus()
    const outside = (e: Event) => {
      if (e.target instanceof Node && panel.contains(e.target)) return
      e.stopPropagation()
      if (e instanceof KeyboardEvent && e.key === 'Escape' && !e.isComposing) {
        if (boardOnly) onClose()
        else setView('tray')
      }
    }
    const events = ['keydown', 'copy', 'cut', 'paste']
    for (const event of events) document.addEventListener(event, outside, true)
    return () => {
      for (const event of events) document.removeEventListener(event, outside, true)
      for (const sibling of hidden) sibling.removeAttribute('inert')
    }
  }, [view, boardOnly, onClose])

  // Keys typed in Stash stay in it: no canvas shortcut acts on them. Escape steps back: out of words being
  // typed, from the board to the tray, then closed.
  const onKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    e.stopPropagation()
    if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
    e.preventDefault()
    if (e.target === typed.current && words !== '') root.current?.focus()
    else if (view === 'board' && !boardOnly) setView('tray')
    else onClose()
  }

  const onPaste = (e: ReactClipboardEvent<HTMLElement>) => {
    const files = Array.from(e.clipboardData.files)
    if (files.length === 0) return
    e.preventDefault()
    void captureFiles(files)
  }

  const onDragStart = (e: ReactDragEvent<HTMLElement>, item: InboxItem) => {
    if (!placeable || placingNow.current.has(item.id)) {
      e.preventDefault()
      return
    }
    e.dataTransfer.clearData()
    e.dataTransfer.setData(INBOX_DRAG_TYPE, item.id)
    e.dataTransfer.effectAllowed = 'copy'
    setDragging(item.id)
  }

  const cards = (group: InboxGroup) =>
    group.items.map((item) => (
      <Card
        key={item.id}
        item={item}
        picture={pictureKey(item) ? (pictures.get(pictureKey(item)!) ?? null) : null}
        placeable={placeable}
        showPlace={!boardOnly}
        placing={placing.has(item.id)}
        dragging={dragging === item.id}
        onPlace={() => void placeItem(item)}
        onDragStart={(e) => onDragStart(e, item)}
        onDragEnd={() => setDragging(null)}
      />
    ))

  const listed = (
    <>
      {items === null && !failed && <p className="inbox-quiet">Loading…</p>}
      {items === null && failed && <p className="inbox-quiet">{UNREACHABLE}</p>}
      {items !== null && count === 0 && <p className="inbox-empty">Nothing in your Stash yet.</p>}
      {groups.map((group) => (
        <section key={group.name || '\n'} className={group.name ? 'inbox-group is-frame' : 'inbox-group'} aria-label={group.name || 'Not sorted'}>
          {group.name && <h3 className="inbox-group-name">{group.name}</h3>}
          <ul className="inbox-cards" role="list">
            {cards(group)}
          </ul>
        </section>
      ))}
    </>
  )

  const notes = (
    <>
      {items !== null && failed && <p className="inbox-quiet">{UNREACHABLE}</p>}
      {warnings.map((w, i) => (
        <p key={i} className="inbox-quiet">
          {w}
        </p>
      ))}
    </>
  )

  return (
    <section
      ref={root}
      className={`inbox inbox-${view}${boardOnly ? ' is-alone' : ''}${fileOver ? ' is-file-over' : ''}`}
      aria-label="Stash"
      data-clipboard="own"
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onPaste={onPaste}
      // A press on a button keeps the focus where it was, as on the canvas's own panels, so shortcuts still reach the board.
      onMouseDown={(e) => {
        if ((e.target as HTMLElement).closest('button')) e.preventDefault()
      }}
    >
      <header className="inbox-head">
        <h2 className="inbox-title">Stash</h2>
        {!boardOnly && (
          <button type="button" className="text-btn inbox-switch" onClick={() => setView(view === 'tray' ? 'board' : 'tray')}>
            {view === 'tray' ? 'Open Stash' : 'Back to tray'}
          </button>
        )}
        <button type="button" className="toast-close inbox-close" aria-label="Close Stash" onClick={onClose}>
          <CloseIcon />
        </button>
      </header>

      <form
        className="inbox-capture"
        onSubmit={(e) => {
          e.preventDefault()
          void submitWords()
        }}
      >
        <textarea
          ref={typed}
          className="inbox-words"
          aria-label="Words or a link to capture"
          placeholder="Words, a link, a picture or a video"
          rows={1}
          value={words}
          spellCheck={false}
          onChange={(e) => {
            const value = e.target.value
            setDraft(now => ({ ...now, words: value }))
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void submitWords()
            }
          }}
        />
        <button type="button" className="icon-btn inbox-pick" aria-label="Choose pictures to capture" aria-description="Also accepts MP4 and WebM videos" data-tip="Choose pictures or videos" data-tip-side="bottom" onClick={() => filePicker.current?.click()}>
          <ImageIcon />
        </button>
        <button type="submit" className="text-btn inbox-add" disabled={captureOf(words) === null}>
          Capture
        </button>
        <input
          ref={filePicker}
          type="file"
          accept="image/*,video/mp4,video/webm"
          multiple
          hidden
          aria-label="Pictures to capture"
          onChange={(e) => {
            const files = Array.from(e.currentTarget.files ?? [])
            e.currentTarget.value = ''
            if (files.length > 0) void captureFiles(files)
          }}
        />
      </form>
      {(said !== null || sending > 0) && (
        <p className={said !== null ? 'inbox-said' : 'inbox-quiet inbox-sending'} role={said !== null ? 'alert' : 'status'}>
          {said ?? 'Capturing…'}
        </p>
      )}

      <div className="inbox-body">
        {waiting.map((text, i) => (
          <div key={i} className="inbox-recovery">
            <div><strong>Unsent draft</strong><p>{text}</p></div>
            <button type="button" className="text-btn" onClick={() => {
              setDraft(now => {
                const rest = now.waiting.filter((_, index) => index !== i)
                if (now.words) rest.push(now.words)
                return { words: text, waiting: rest }
              })
              typed.current?.focus()
            }}>Edit</button>
          </div>
        ))}
        {listed}
        {notes}
      </div>
      {fileOver && <div className="inbox-drop-cue" aria-hidden="true">Drop to capture</div>}
    </section>
  )
}

interface CardProps {
  item: InboxItem
  picture: string | null
  placeable: boolean
  showPlace: boolean
  placing: boolean
  dragging: boolean
  onPlace: () => void
  onDragStart: (e: ReactDragEvent<HTMLElement>) => void
  onDragEnd: () => void
}

function videoBadge({ size, durationSec }: InboxVideo) {
  if (durationSec) return formatDuration(durationSec)
  if (!size) return 'Video'
  return size < 1024 ** 2 ? `${Math.ceil(size / 1024)} KB` : `${(size / 1024 ** 2).toFixed(1)} MB`
}

/** One capture: its preview, where it came from and when (rule 78), and Place. */
function Card({ item, picture, placeable, showPlace, placing, dragging, onPlace, onDragStart, onDragEnd }: CardProps) {
  const kind = kindOf(item)
  const href = safeHref(item.url)
  const name = nameOf(item)
  const { width, height } = item.video ?? item.image ?? {}
  const ratio = width && height ? Math.min(2.4, Math.max(0.6, width / height)) : 1.5
  const at = Number.isFinite(item.created) ? new Date(item.created) : null
  return (
    <li
      className={`inbox-card is-${kind}${dragging ? ' is-dragging' : ''}${placing ? ' is-placing' : ''}`}
      draggable={placeable && !placing}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      aria-label={name}
    >
      {item.video && (
        <>
          <div className="inbox-picture inbox-video" style={{ aspectRatio: String(ratio) }}>
            {picture && picture !== 'failed'
              ? <img src={picture} alt="" draggable={false} />
              : (!item.video.posterAsset || picture === 'failed') && <video src={`/api/stash/video/${encodeURIComponent(item.id)}#t=0.1`} muted playsInline preload="metadata" draggable={false} aria-hidden="true" />}
            <span className="inbox-video-badge">{videoBadge(item.video)}</span>
          </div>
          <p className="inbox-caption" title={item.video.name}>{item.video.name}</p>
        </>
      )}
      {item.image && (
        <div className="inbox-picture" style={{ aspectRatio: String(ratio) }}>
          {picture && picture !== 'failed' ? <img src={picture} alt="" draggable={false} /> : <span className="inbox-picture-missing">{picture === 'failed' ? item.image.name : ''}</span>}
        </div>
      )}
      {kind === 'words' && <p className="inbox-words-text">{item.text}</p>}
      {kind === 'picture' && item.text.trim() !== '' && <p className="inbox-caption">{item.text}</p>}
      {kind === 'link' && href && (
        <div className="inbox-link">
          {item.text.trim() !== '' && item.text.trim() !== item.url && <p className="inbox-link-title">{item.text}</p>}
          <a href={href} target="_blank" rel="noopener noreferrer" draggable={false} className="inbox-link-site">
            {siteOf(href)}
          </a>
        </div>
      )}
      <div className="inbox-card-foot">
        <span className="inbox-source">{item.source}</span>
        {at && (
          <time className="inbox-when" dateTime={at.toISOString()} title={at.toLocaleString()}>
            {whenOf(item.created)}
          </time>
        )}
        {showPlace && (
          <button type="button" className="text-btn inbox-place" disabled={placing || !placeable} aria-label={`Place ${name}`} onClick={onPlace}>
            {placing ? 'Placing…' : 'Place'}
          </button>
        )}
      </div>
    </li>
  )
}
