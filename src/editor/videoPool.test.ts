import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_ACTIVE_VIDEO_DECODERS, VideoDecoderPool } from './videoPool.ts'
import { SceneLayer } from './sceneLayer.ts'
import type { VideoRecord } from '../model/types.ts'

let pool: VideoDecoderPool
const config = { src: 'blob:test', muted: true, loop: true, durationSec: 10 }
const slot = () => document.createElement('div')

beforeEach(() => {
  pool = new VideoDecoderPool()
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(2)
})
afterEach(() => {
  pool.dispose()
  vi.restoreAllMocks()
})

describe('VideoDecoderPool', () => {
  it('keeps at most eight players, protecting hover and evicting the least recently used pin', () => {
    for (let i = 0; i < MAX_ACTIVE_VIDEO_DECODERS + 1; i++) pool.register(String(i), slot(), config)
    pool.togglePlay('0')
    pool.setHover('0')
    for (let i = 1; i < 8; i++) pool.togglePlay(String(i))
    const evicted = pool.videoElement('2')!
    pool.seek('1', 4)
    pool.togglePlay('8')
    expect(pool.activeCount()).toBe(8)
    expect(pool.snapshot('0').playing).toBe(true)
    expect(pool.snapshot('1')).toMatchObject({ pinned: true, currentTime: 4 })
    expect(pool.snapshot('2').active).toBe(false)
    expect(evicted.hasAttribute('src')).toBe(false)
    expect(evicted.parentNode).toBeNull()
    expect(evicted.pause).toHaveBeenCalledTimes(1)
    expect(evicted.load).toHaveBeenCalledTimes(1)
    pool.dispose()
    expect(pool.activeCount()).toBe(0)
    expect(evicted.load).toHaveBeenCalledTimes(9)
  })

  it('does not auto-play on hover, plays until paused on Play, and releases paused hover scrub decoders on leave', () => {
    pool.register('a', slot(), config)
    pool.register('b', slot(), config)
    const changed = vi.fn()
    const stop = pool.subscribe(changed)
    pool.setHover('a')
    expect(pool.snapshot('a')).toMatchObject({ active: false, playing: false, pinned: false })
    pool.seek('a', 2)
    expect(pool.videoElement('a')).not.toBeNull()
    pool.setHover('b')
    expect(pool.videoElement('a')).toBeNull()
    // Clicking Play on a hovered card plays continuously across hover leave until Pause is clicked.
    pool.togglePlay('b')
    expect(pool.snapshot('b')).toMatchObject({ playing: true, pinned: true })
    pool.setHover(null)
    expect(pool.snapshot('b')).toMatchObject({ playing: true, pinned: true })
    pool.toggleMute('b')
    expect(pool.videoElement('b')?.muted).toBe(false)
    pool.togglePlay('b')
    expect(pool.snapshot('b')).toMatchObject({ playing: false, pinned: false })
    expect(changed).toHaveBeenCalled()
    stop()
    changed.mockClear()
    pool.pauseAll()
    expect(pool.activeCount()).toBe(0)
    expect(changed).not.toHaveBeenCalled()
  })

  it('clamps seeks, wraps a loop and stops at a non-looping trim end', () => {
    const trimmed = { ...config, trimStartSec: 2, trimEndSec: 6 }
    pool.register('a', slot(), trimmed)
    pool.togglePlay('a')
    const video = pool.videoElement('a')!
    video.dispatchEvent(new Event('loadedmetadata'))
    expect(video.currentTime).toBe(2)
    pool.seek('a', -1)
    expect(video.currentTime).toBe(2)
    video.currentTime = 6.1
    video.dispatchEvent(new Event('timeupdate'))
    expect(video.currentTime).toBe(2)
    video.dispatchEvent(new Event('ended'))
    expect(pool.snapshot('a').playing).toBe(true)
    pool.updateConfig('a', { ...trimmed, loop: false })
    video.currentTime = 7
    video.dispatchEvent(new Event('seeked'))
    expect(video.currentTime).toBe(6)
    expect(pool.snapshot('a')).toMatchObject({ playing: false, pinned: false, currentTime: 6 })
    pool.togglePlay('a')
    expect(video.currentTime).toBe(2)
  })

  it('does not seek mid-trim when requestVideoFrameCallback reports mediaTime slightly ahead of currentTime', () => {
    const trimmed = { ...config, trimStartSec: 0.1, trimEndSec: 1.55 }
    pool.register('a', slot(), trimmed)
    const frames: Array<(now: number, meta: VideoFrameCallbackMetadata) => void> = []
    const prev = Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, 'requestVideoFrameCallback')
    Object.defineProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback', {
      configurable: true,
      value: (cb: (now: number, meta: VideoFrameCallbackMetadata) => void) => {
        frames.push(cb)
        return frames.length
      },
    })
    try {
      pool.togglePlay('a')
      const video = pool.videoElement('a')!
      video.currentTime = 0.4
      const setTime = vi.spyOn(video, 'currentTime', 'set')
      const cb = frames.shift()!
      cb(16, { mediaTime: 0.416 } as VideoFrameCallbackMetadata)
      expect(setTime).not.toHaveBeenCalled()
      expect(pool.snapshot('a').playing).toBe(true)
      const cb2 = frames.shift()!
      cb2(32, { mediaTime: 1.54 } as VideoFrameCallbackMetadata)
      expect(setTime).toHaveBeenCalledWith(0.1)
    } finally {
      if (prev) Object.defineProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback', prev)
      else delete (HTMLVideoElement.prototype as Partial<HTMLVideoElement>).requestVideoFrameCallback
    }
  })

  it('retries blocked autoplay muted, ignoring stale rejections after release', async () => {
    pool.register('a', slot(), { ...config, muted: false })
    const play = vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new Error('blocked'))
    pool.togglePlay('a')
    await Promise.resolve()
    expect(play).toHaveBeenCalledTimes(2)
    expect(pool.snapshot('a')).toMatchObject({ muted: true, playing: true })
    pool.toggleMute('a')
    pool.release('a')
    play.mockRejectedValueOnce(new Error('blocked'))
    pool.togglePlay('a')
    pool.unregister('a')
    await Promise.resolve()
    expect(play).toHaveBeenCalledTimes(3)
  })

  it('mounts above a poster, updates in place, and releases on culling, removal and disposal', () => {
    const poster = new Image(128, 72)
    poster.src = 'blob:poster'
    const layer = new SceneLayer({ videoPool: pool, videoUrl: () => config.src, getImage: () => poster })
    const rec: VideoRecord = { type: 'video', id: 'v', assetId: 'a', scaleX: 1, scaleY: 1, left: 0, top: 0, angle: 0, durationSec: 12 }
    layer.setRecords({ frames: [], objects: [rec] })
    const el = layer.elementOf('v')!
    expect(el.dataset.noPoster).toBe('true')
    expect(el.style.width).toBe('640px')
    expect(el.querySelector('.scene-video-badge')?.textContent).toContain('0:12')
    expect(pool.activeCount()).toBe(0)
    pool.togglePlay('v')
    const player = el.querySelector('video')
    expect(player).toBeTruthy()
    expect(el.dataset.playing).toBe('true')
    layer.updateItem({ ...rec, posterAssetId: 'p', muted: false })
    expect(el.style.width).toBe('128px')
    expect(el.querySelector('img')?.src).toBe(poster.src)
    expect(el.querySelector('video')).toBe(player)
    expect(player?.muted).toBe(false)
    layer.updateItem({ ...rec, left: 10000 })
    layer.cull({ width: 500, height: 500 })
    expect(pool.activeCount()).toBe(0)
    layer.uncullAll()
    pool.togglePlay('v')
    expect(pool.activeCount()).toBe(1)
    layer.setRecords({ frames: [], objects: [] })
    expect(pool.activeCount()).toBe(0)
    layer.setRecords({ frames: [], objects: [rec] })
    pool.togglePlay('v')
    layer.dispose()
    expect(pool.activeCount()).toBe(0)
  })
})
