import { newId } from '../model/id.ts'
import { isVideoMime } from '../model/types.ts'
import type { StoredAsset, VideoRecord } from '../model/types.ts'
import type { Size } from '../model/viewport.ts'
import { isImageFile } from './assets.ts'

export function isVideoFile(file: File): boolean {
  return isVideoMime(file.type) || (!file.type && /\.(mp4|webm)$/i.test(file.name))
}

export function isSupportedMediaFile(file: File): boolean {
  return isImageFile(file) || isVideoFile(file)
}

export function formatDuration(sec: number | undefined): string {
  if (sec === undefined || !Number.isFinite(sec) || sec < 0) return ''
  const pad = (n: number) => String(Math.floor(n)).padStart(2, '0')
  const minutes = Math.floor(sec / 60)
  const prefix = minutes < 60 ? String(minutes) : `${Math.floor(minutes / 60)}:${pad(minutes % 60)}`
  return `${prefix}:${pad(sec % 60)}`
}

export function videoSize(rec: Pick<VideoRecord, 'sourceWidth' | 'sourceHeight'>, poster?: Size): Size {
  if (rec.sourceWidth && rec.sourceHeight) return { width: rec.sourceWidth, height: rec.sourceHeight }
  return poster?.width && poster.height ? poster : { width: 640, height: 360 }
}

export class VideoUnsupportedError extends Error {
  constructor(name: string) {
    super(`Could not read ${name} (unsupported video codec or unreadable file).`)
    this.name = 'VideoUnsupportedError'
  }
}

export interface ProbedVideo {
  sourceWidth: number
  sourceHeight: number
  durationSec?: number
  posterTimeSec: number
  poster: StoredAsset
  keyframes: StoredAsset[]
}

export async function captureCanvasImage(source: HTMLVideoElement, maxSide: number): Promise<{ bytes: ArrayBuffer; type: string; width: number; height: number }> {
  const { videoWidth: w, videoHeight: h } = source
  if (!w || !h) throw new VideoUnsupportedError('video')
  const scale = Math.min(1, maxSide / Math.max(w, h))
  const canvas = document.createElement('canvas')
  const width = canvas.width = Math.max(1, Math.round(w * scale))
  const height = canvas.height = Math.max(1, Math.round(h * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Cannot draw a video frame.')
  ctx.drawImage(source, 0, 0, width, height)
  const encode = (type: string) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.85))
  const blob = await encode('image/webp') ?? await encode('image/png')
  if (!blob) throw new Error('Cannot encode a video frame.')
  return { bytes: await blob.arrayBuffer(), type: blob.type, width, height }
}

export async function frameAsset(video: HTMLVideoElement, name: string, suffix: string, maxSide: number): Promise<StoredAsset> {
  const { bytes, type } = await captureCanvasImage(video, maxSide)
  const stem = name.replace(/\.[^.]*$/, '') || 'video'
  return { id: newId(), name: `${stem}-${suffix}.${type === 'image/webp' ? 'webp' : 'png'}`, bytes, type }
}

export function releaseVideoElement(video: HTMLVideoElement) {
  video.pause()
  video.removeAttribute('src')
  video.load()
}

// Listen before changing src or currentTime. A corrupt stream can stall without firing error.
function waitFor(video: HTMLVideoElement, event: string, start?: () => void, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = (ok: boolean) => {
      clearTimeout(timer)
      video.removeEventListener(event, done)
      video.removeEventListener('error', fail)
      signal?.removeEventListener('abort', fail)
      if (ok) resolve()
      else reject(new VideoUnsupportedError('video'))
    }
    const done = () => finish(true)
    const fail = () => finish(false)
    const timer = setTimeout(fail, 15_000)
    video.addEventListener(event, done)
    video.addEventListener('error', fail)
    signal?.addEventListener('abort', fail)
    if (signal?.aborted) return fail()
    try {
      start?.()
    } catch {
      fail()
    }
  })
}

async function openVideo(video: HTMLVideoElement, src: string, signal?: AbortSignal) {
  video.muted = true
  video.preload = 'auto'
  video.playsInline = true
  await waitFor(video, 'loadedmetadata', () => { video.src = src }, signal)
  if (!video.videoWidth || !video.videoHeight) throw new VideoUnsupportedError('video')
  if (video.readyState < 2) await waitFor(video, 'loadeddata', undefined, signal)
}

async function seekFrame(video: HTMLVideoElement, sec: number, signal?: AbortSignal) {
  if (video.currentTime !== sec) await waitFor(video, 'seeked', () => { video.currentTime = sec }, signal)
  if (video.readyState < 2 || video.error) throw new VideoUnsupportedError('video')
}

/** The player may have returned to its poster or been evicted since the last seek. */
export async function capturePosterAt(src: string, name: string, sec: number, signal: AbortSignal): Promise<StoredAsset> {
  const video = document.createElement('video')
  try {
    await openVideo(video, src, signal)
    await seekFrame(video, sec, signal)
    return await frameAsset(video, name, 'poster', 1280)
  } finally {
    releaseVideoElement(video)
  }
}

interface ProbeOptions {
  maxPosterSide?: number
  maxKeyframeSide?: number
  signal?: AbortSignal
}

export async function probeAndExtractVideo(file: File | Blob, name: string, opts?: ProbeOptions): Promise<ProbedVideo> {
  const url = URL.createObjectURL(file)
  try {
    return await probeAndExtractVideoUrl(url, name, opts)
  } finally {
    URL.revokeObjectURL(url)
  }
}

export async function probeAndExtractVideoUrl(
  src: string,
  name: string,
  opts: ProbeOptions = {},
): Promise<ProbedVideo> {
  const video = document.createElement('video')
  try {
    await openVideo(video, src, opts.signal)
    const { videoWidth: sourceWidth, videoHeight: sourceHeight } = video
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0
    const posterTimeSec = duration < 0.5 ? 0 : Math.min(0.5, duration * 0.1)
    await seekFrame(video, posterTimeSec, opts.signal)
    const poster = await frameAsset(video, name, 'poster', opts.maxPosterSide ?? 1280)
    const fractions = duration < 0.5 ? [0] : duration >= 6 ? [0.15, 0.4, 0.65, 0.85] : [0.2, 0.5, 0.8]
    const keyframes: StoredAsset[] = []
    for (const fraction of fractions) {
      await seekFrame(video, fraction * duration, opts.signal)
      keyframes.push(await frameAsset(video, name, `kf${keyframes.length + 1}`, opts.maxKeyframeSide ?? 960))
    }
    return { sourceWidth, sourceHeight, ...(duration && { durationSec: duration }), posterTimeSec, poster, keyframes }
  } catch {
    throw new VideoUnsupportedError(name)
  } finally {
    releaseVideoElement(video)
  }
}
