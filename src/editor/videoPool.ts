import { releaseVideoElement } from './videoMedia.ts'

export const MAX_ACTIVE_VIDEO_DECODERS = 8

export interface VideoConfig {
  src: string
  loop: boolean
  muted: boolean
  trimStartSec?: number
  trimEndSec?: number
  durationSec?: number
}

export interface VideoPlaybackSnapshot {
  active: boolean
  playing: boolean
  pinned: boolean
  muted: boolean
  currentTime: number
  duration: number
  ready: boolean
}

interface Card {
  id: string
  slot: HTMLElement
  config: VideoConfig
  time: number
  muted: boolean
  snapshot?: VideoPlaybackSnapshot
}

interface Player {
  card: Card
  video: HTMLVideoElement
  events: AbortController
  pinned: boolean
  playing: boolean
  request: number
  trimRaf?: number
  trimVfc?: number
}

const idle: VideoPlaybackSnapshot = { active: false, playing: false, pinned: false, muted: true, currentTime: 0, duration: 0, ready: false }

function bounds(card: Card, video?: HTMLVideoElement) {
  const duration = video && Number.isFinite(video.duration) && video.duration > 0 ? video.duration : card.config.durationSec ?? 0
  const end = Math.min(card.config.trimEndSec ?? Infinity, duration || Infinity)
  const start = card.config.trimStartSec ?? 0
  return { duration, start: start < end ? start : 0, end }
}

/** Slots are cheap. Only the most recently used players retain a media resource. */
export class VideoDecoderPool {
  private readonly cards = new Map<string, Card>()
  private readonly active = new Map<string, Player>()
  private readonly listeners = new Set<() => void>()
  private hover: string | null = null

  register(id: string, slot: HTMLElement, config: VideoConfig): void {
    if (this.cards.get(id)?.slot === slot) return this.updateConfig(id, config)
    this.unregister(id)
    const card = { id, slot, config, time: config.trimStartSec ?? 0, muted: config.muted }
    this.cards.set(id, card)
    this.emit(card)
  }

  unregister(id: string) {
    if (!this.cards.has(id)) return
    this.release(id)
    this.cards.delete(id)
    for (const listener of this.listeners) listener()
  }

  updateConfig(id: string, config: VideoConfig): void {
    const card = this.cards.get(id)
    if (!card) return
    if (card.config.src !== config.src) {
      this.unregister(id)
      return this.register(id, card.slot, config)
    }
    if (card.config.muted !== config.muted) card.muted = config.muted
    card.config = config
    const player = this.active.get(id)
    const { start, end } = bounds(card, player?.video)
    card.time = Math.min(end, Math.max(start, card.time))
    if (player) {
      player.video.muted = card.muted
      this.enforce(player)
      this.syncTrimMonitor(player)
    }
    this.emit(card)
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  snapshot(id: string): VideoPlaybackSnapshot {
    return this.cards.get(id)?.snapshot ?? idle
  }

  private emit(card: Card) {
    const player = this.active.get(card.id)
    const video = player?.video
    const snapshot = {
      active: !!player, playing: !!player?.playing, pinned: !!player?.pinned, muted: card.muted,
      currentTime: card.time, duration: bounds(card, video).duration, ready: !!video && video.readyState >= 2,
    }
    const last = card.snapshot
    if (last && (Object.keys(snapshot) as (keyof VideoPlaybackSnapshot)[]).every((k) => last[k] === snapshot[k])) return
    card.snapshot = snapshot
    if (card.slot.parentElement) card.slot.parentElement.dataset.playing = String(snapshot.playing)
    if (video && snapshot.ready) video.hidden = false
    for (const listener of this.listeners) listener()
  }

  activeCount(): number { return this.active.size }
  videoElement(id: string): HTMLVideoElement | null { return this.active.get(id)?.video ?? null }

  private touch(player: Player) {
    const id = player.card.id
    this.active.delete(id)
    this.active.set(id, player)
  }

  private acquire(id: string): Player | undefined {
    const card = this.cards.get(id)
    if (!card?.config.src) return
    const existing = this.active.get(id)
    if (existing) {
      this.touch(existing)
      return existing
    }
    if (this.active.size >= MAX_ACTIVE_VIDEO_DECODERS) {
      const ids = [...this.active.keys()]
      this.release(ids.find((key) => key !== this.hover) ?? ids[0]!)
    }
    const video = card.slot.ownerDocument.createElement('video')
    video.preload = 'auto'
    video.playsInline = true
    video.muted = card.muted
    video.hidden = true
    video.style.cssText = 'width:100%;height:100%;object-fit:cover'
    const events = new AbortController()
    const player: Player = { card, video, events, pinned: false, playing: false, request: 0 }
    this.active.set(id, player)
    const on = (event: string, fn: () => void) => video.addEventListener(event, fn, { signal: events.signal })
    on('loadedmetadata', () => {
      const { start, end } = bounds(card, video)
      card.time = Math.min(end, Math.max(start, card.time))
      if (video.currentTime !== card.time) video.currentTime = card.time
      this.emit(card)
    })
    on('loadeddata', () => this.emit(card))
    on('playing', () => this.emit(card))
    on('pause', () => {
      if (video.paused && !video.ended) {
        this.stopTrimMonitor(player)
        player.playing = player.pinned = false
        this.emit(card)
      }
    })
    for (const event of ['timeupdate', 'seeked', 'ended']) on(event, () => this.enforce(player, event === 'ended'))
    on('error', () => this.release(id))
    card.slot.append(video)
    video.src = card.config.src
    return player
  }

  private stopTrimMonitor(player: Player) {
    if (player.trimRaf !== undefined) {
      cancelAnimationFrame(player.trimRaf)
      player.trimRaf = undefined
    }
    if (player.trimVfc !== undefined) {
      if (typeof player.video.cancelVideoFrameCallback === 'function') player.video.cancelVideoFrameCallback(player.trimVfc)
      player.trimVfc = undefined
    }
  }

  private syncTrimMonitor(player: Player) {
    const wants = player.playing && player.card.config.trimEndSec !== undefined
    if (!wants) {
      this.stopTrimMonitor(player)
      return
    }
    if (player.trimRaf === undefined && typeof requestAnimationFrame === 'function') {
      const tick = () => {
        player.trimRaf = undefined
        if (!player.playing || this.active.get(player.card.id) !== player) return
        this.enforce(player)
        if (player.playing && player.card.config.trimEndSec !== undefined && this.active.get(player.card.id) === player) {
          player.trimRaf = requestAnimationFrame(tick)
        }
      }
      player.trimRaf = requestAnimationFrame(tick)
    }
    const v = player.video
    if (player.trimVfc === undefined && typeof v.requestVideoFrameCallback === 'function') {
      const onFrame = (_now: number, meta: VideoFrameCallbackMetadata) => {
        player.trimVfc = undefined
        if (!player.playing || this.active.get(player.card.id) !== player) return
        this.enforce(player, false, meta.mediaTime)
        if (player.playing && player.card.config.trimEndSec !== undefined && this.active.get(player.card.id) === player) {
          player.trimVfc = v.requestVideoFrameCallback(onFrame)
        }
      }
      player.trimVfc = v.requestVideoFrameCallback(onFrame)
    }
  }

  private enforce(player: Player, ended = false, mediaTime?: number) {
    const { video, card } = player
    const { start, end } = bounds(card, video)
    if (video.readyState === 0 && !ended) return
    if (video.seeking && !ended) return
    const raw = video.currentTime
    const probe = mediaTime !== undefined && Number.isFinite(mediaTime) ? Math.max(raw, mediaTime) : raw
    const lead = player.playing && card.config.trimEndSec !== undefined ? Math.min(0.025, Math.max(0, (end - start) * 0.4)) : 0
    const restart = (ended || video.ended) && card.config.loop && player.playing
    let seekTo: number | undefined
    if (ended || video.ended || probe >= end - lead) {
      if (card.config.loop && player.playing) {
        seekTo = start
      } else {
        if (Number.isFinite(end)) seekTo = end
        this.pause(player)
      }
    } else if (raw < start) {
      seekTo = start
    }
    card.time = seekTo ?? raw
    if (seekTo !== undefined && seekTo !== raw) video.currentTime = seekTo
    if (restart && video.paused) this.play(player)
    this.emit(card)
  }

  private pause(player: Player) {
    this.stopTrimMonitor(player)
    player.request++
    player.playing = player.pinned = false
    player.video.pause()
  }

  private play(player: Player) {
    const { video, card } = player
    const request = ++player.request
    player.playing = true
    this.syncTrimMonitor(player)
    this.emit(card)
    const failed = () => {
      if (request !== player.request) return
      if (!video.muted) {
        video.muted = card.muted = true
        this.play(player)
      } else {
        this.stopTrimMonitor(player)
        player.playing = player.pinned = false
        this.emit(card)
      }
    }
    try {
      void video.play()?.catch(failed)
    } catch {
      failed()
    }
  }

  setHover(id: string | null) {
    if (id === this.hover) return
    const prev = this.hover
    this.hover = id
    if (prev && !this.active.get(prev)?.pinned) this.release(prev)
    if (!id) return
    const player = this.acquire(id)
    if (player && !player.playing) this.resume(player)
  }

  private resume(player: Player) {
    const { card, video } = player
    const { start, end } = bounds(card, video)
    if (card.time >= end || video.ended) {
      card.time = start
      if (video.readyState) video.currentTime = start
    }
    this.play(player)
  }

  togglePlay(id: string) {
    const player = this.acquire(id)
    if (!player) return
    if (player.playing) this.pause(player)
    else {
      player.pinned = true
      this.resume(player)
    }
    this.emit(player.card)
  }

  toggleMute(id: string) {
    const card = this.cards.get(id)
    if (!card) return
    card.muted = !card.muted
    const player = this.active.get(id)
    if (player) {
      this.touch(player)
      player.video.muted = card.muted
    }
    this.emit(card)
  }

  seek(id: string, sec: number) {
    if (!Number.isFinite(sec)) return
    const player = this.acquire(id)
    if (!player) return
    const { card, video } = player
    const { start, end } = bounds(card, video)
    card.time = Math.min(end, Math.max(start, sec))
    if (video.readyState) video.currentTime = card.time
    this.emit(card)
  }

  release(id: string) {
    if (this.hover === id) this.hover = null
    const player = this.active.get(id)
    if (!player) return
    this.stopTrimMonitor(player)
    this.active.delete(id)
    player.events.abort()
    if (player.video.readyState >= 1) {
      const { start, end } = bounds(player.card, player.video)
      player.card.time = Math.min(end, Math.max(start, player.video.currentTime))
    }
    player.request++
    releaseVideoElement(player.video)
    player.video.remove()
    this.emit(player.card)
  }

  pauseAll() {
    this.hover = null
    for (const id of this.active.keys()) this.release(id)
  }

  dispose() {
    this.listeners.clear()
    this.pauseAll()
    this.cards.clear()
  }
}
