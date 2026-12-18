/**
 * The inbox (agent canvas Slice 12, rules 77 to 78 and I1 to I2 in docs/agent-canvas-spec.md): captures
 * waiting in the vault with no place on a board yet. What the server sends for each, and the pure rules
 * the tray and the inbox board read it by.
 */

import { isVideoMime, VIDEO_REMOTE_MAX_BYTES } from './types.ts'

export interface InboxVideo {
  asset: string
  name: string
  type: 'video/mp4' | 'video/webm'
  size?: number
  /** Populated when a desktop or Mac tab opens Inbox or places the video. */
  posterAsset?: string
  keyframeAssets?: string[]
  width?: number
  height?: number
  durationSec?: number
}

/** One waiting capture, as `GET /api/inbox` sends it. */
export interface InboxItem {
  id: string
  /** The words; for a picture its name, for a link the page's title (I2). */
  text: string
  /** Where it came from (rule 78). */
  source: string
  /** When it was captured, in ms (rule 78). */
  created: number
  /** The inbox board frame it was sorted into (rule 77b); empty when not sorted. */
  group: string
  /** The page a captured link points to (I2). */
  url?: string
  /** The picture: a captured image, or a link's preview picture (I2). */
  video?: InboxVideo
  image?: { asset: string; name: string; width: number; height: number }
}

/** The largest picture the capture box sends. */
export const CAPTURE_LIMIT_BYTES = 32 * 1024 * 1024
export const CAPTURE_VIDEO_LIMIT_BYTES = VIDEO_REMOTE_MAX_BYTES

/** What one capture sends: words, a link, or a picture. */
export type Capture = { text: string } | { url: string } | { image: { name: string; base64: string } }

/**
 * Typed or pasted words as a capture: a single http(s) address alone is a link, anything else is words.
 * Null when there is nothing but spaces.
 */
export function captureOf(typed: string): { text: string } | { url: string } | null {
  const words = typed.trim()
  if (words === '') return null
  if (/^https?:\/\/\S+$/i.test(words) && safeHref(words) !== null) return { url: words }
  return { text: words }
}

/** An address that can be opened from the inbox: http or https only; null for anything else. */
export function safeHref(url: string | undefined): string | null {
  if (!url) return null
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null
  } catch {
    return null
  }
}

/** The site a link is on, without `www.`, for the line under its title. */
export function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

export type InboxKind = 'video' | 'picture' | 'link' | 'words'

export const kindOf = (item: InboxItem): InboxKind => (item.video ? 'video' : safeHref(item.url) !== null ? 'link' : item.image ? 'picture' : 'words')

/** A group of the tray and the inbox board; `name` empty for the captures not sorted into a frame. */
export interface InboxGroup {
  name: string
  items: InboxItem[]
}

/**
 * The captures by frame: the ones not sorted first, then each frame in the order its first capture comes.
 * Within a group the server's order is kept. Captures in `hidden` are left out.
 */
export function groupsOf(items: readonly InboxItem[], hidden: ReadonlySet<string> = new Set()): InboxGroup[] {
  const loose: InboxItem[] = []
  const byName = new Map<string, InboxItem[]>()
  for (const item of items) {
    if (hidden.has(item.id)) continue
    const name = item.group.trim()
    if (name === '') {
      loose.push(item)
      continue
    }
    const list = byName.get(name)
    if (list) list.push(item)
    else byName.set(name, [item])
  }
  const groups: InboxGroup[] = [...byName].map(([name, list]) => ({ name, items: list }))
  return loose.length > 0 ? [{ name: '', items: loose }, ...groups] : groups
}

const pad = (n: number) => String(n).padStart(2, '0')
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * When a capture came, shortly: the time on the day it is read, `Yesterday`, the day and month this year,
 * and the year too before that. Local time.
 */
export function whenOf(created: number, now: number = Date.now()): string {
  const at = new Date(created)
  const today = new Date(now)
  const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
  if (sameDay(at, today)) return `${pad(at.getHours())}:${pad(at.getMinutes())}`
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
  if (sameDay(at, yesterday)) return 'Yesterday'
  const day = `${at.getDate()} ${MONTHS[at.getMonth()]}`
  return at.getFullYear() === today.getFullYear() ? day : `${day} ${at.getFullYear()}`
}

/** A file the capture box will not send, and why; null when it may go. */
export function refusalOf(file: { name: string; size: number; type: string }): string | null {
  if (isVideoMime(file.type) || (!file.type && /\.(mp4|webm)$/i.test(file.name))) {
    return file.size > CAPTURE_VIDEO_LIMIT_BYTES ? `${file.name} is larger than 100 MB.` : null
  }
  if (file.type !== '' && !file.type.startsWith('image/')) return `${file.name} is not a picture or an MP4 or WebM video.`
  if (file.size > CAPTURE_LIMIT_BYTES) return `${file.name} is larger than 32 MB.`
  return null
}

/** The words a capture is read by, for its Place button and its row. */
export function nameOf(item: InboxItem): string {
  const words = item.text.trim().replace(/\s+/g, ' ')
  const name = words || item.video?.name || item.image?.name || (item.url ? siteOf(item.url) : '') || 'Capture'
  return name.length > 60 ? `${name.slice(0, 59)}…` : name
}
