import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { captureCanvasImage, formatDuration, isSupportedMediaFile, isVideoFile, probeAndExtractVideo, probeAndExtractVideoUrl, VideoUnsupportedError } from './videoMedia.ts'
import { createProxy, toRecord } from './objects.ts'
import type { VideoRecord } from '../model/types.ts'

it('accepts MP4 and WebM, guessing from the extension only when no MIME type was supplied', () => {
  expect(isVideoFile(new File([], 'video', { type: 'video/mp4; codecs=avc1' }))).toBe(true)
  expect(isVideoFile(new File([], 'clip.WEBM'))).toBe(true)
  expect(isVideoFile(new File([], 'clip.mp4', { type: 'audio/mp4' }))).toBe(false)
  expect(isSupportedMediaFile(new File([], 'clip.mov'))).toBe(false)
  expect(isSupportedMediaFile(new File([], 'still.png', { type: 'image/png' }))).toBe(true)
})

it('formats whole seconds, omitting unknown durations', () => {
  expect([undefined, NaN, Infinity, -1, 0, 4.9, 83, 3725].map(formatDuration)).toEqual(['', '', '', '', '0:00', '0:04', '1:23', '1:02:05'])
})

it('round-trips a rotated video with real Fabric and independent keyframe arrays', () => {
  const rec: VideoRecord = {
    type: 'video', id: 'v', code: 'AQ', assetId: 'file', sourceWidth: 1920, sourceHeight: 1080,
    left: 120, top: 20, angle: 37, scaleX: 0.25, scaleY: 0.25, frameId: 'f', column: 1, span: 2,
    locked: true, agentDescription: 'blue sky', posterAssetId: 'p', posterTimeSec: 1.5,
    keyframeAssetIds: ['one', 'two'], durationSec: 10, loop: false, muted: false, trimStartSec: 1, trimEndSec: 9,
  }
  const proxy = createProxy(rec, () => undefined)!
  expect(proxy).toMatchObject({ width: 1920, height: 1080, evented: false })
  const copy = toRecord(proxy) as VideoRecord
  expect(copy).toStrictEqual(rec)
  copy.keyframeAssetIds!.pop()
  expect(toRecord(proxy)).toStrictEqual(rec)
})

describe('browser extraction', () => {
  let video: HTMLVideoElement
  const times: number[] = []
  beforeEach(() => {
    vi.useFakeTimers()
    times.length = 0
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:probe')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'src', 'set').mockImplementation(function (this: HTMLMediaElement, src) {
      this.setAttribute('src', src)
      video = this as HTMLVideoElement
    })
    vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(1920)
    vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(1080)
    vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(2)
    vi.spyOn(HTMLMediaElement.prototype, 'currentTime', 'set').mockImplementation(function (this: HTMLVideoElement, time) {
      times.push(time)
      this.dispatchEvent(new Event('seeked'))
    })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb, type) => cb(new Blob(['frame'], { type })))
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  function released() {
    expect(video.pause).toHaveBeenCalled()
    expect(video.hasAttribute('src')).toBe(false)
    expect(video.load).toHaveBeenCalled()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:probe')
    expect(vi.getTimerCount()).toBe(0)
  }

  it.each([[10, 4], [3, 3], [0.2, 1], [Infinity, 1]])('extracts frames from a %s-second clip', async (duration, count) => {
    vi.spyOn(HTMLMediaElement.prototype, 'duration', 'get').mockReturnValue(duration)
    const result = probeAndExtractVideo(new Blob(), 'sample.mp4')
    expect(video).toMatchObject({ muted: true, playsInline: true, preload: 'auto' })
    video.dispatchEvent(new Event('loadedmetadata'))
    const { poster, keyframes, durationSec } = await result
    expect(poster.name).toBe('sample-poster.webp')
    expect(keyframes).toHaveLength(count)
    expect(keyframes[0]?.name).toBe('sample-kf1.webp')
    expect(new Set([poster, ...keyframes].map((asset) => asset.id)).size).toBe(count + 1)
    expect(durationSec).toBe(Number.isFinite(duration) ? duration : undefined)
    if (duration === 10) expect(times).toEqual([0.5, 1.5, 4, 6.5, 8.5])
    released()
  })

  it('samples a vault URL at the requested sizes and releases only its player', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'duration', 'get').mockReturnValue(3)
    const sizes: number[] = []
    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementation(function (this: HTMLCanvasElement, cb, type) {
      sizes.push(this.width)
      cb(new Blob(['frame'], { type }))
    })
    const url = '/api/preview/video/clip'
    const result = probeAndExtractVideoUrl(url, 'cut.mp4', { maxPosterSide: 640, maxKeyframeSide: 160 })
    expect(video.getAttribute('src')).toBe(url)
    video.dispatchEvent(new Event('loadedmetadata'))
    expect(await result).toMatchObject({ sourceWidth: 1920, sourceHeight: 1080, durationSec: 3, poster: { name: 'cut-poster.webp' } })
    expect(sizes).toEqual([640, 160, 160, 160])
    expect(video.hasAttribute('src')).toBe(false)
    expect(video.load).toHaveBeenCalledOnce()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
  })

  it('releases a stalled URL probe when aborted and names the clip', async () => {
    const controller = new AbortController()
    const result = probeAndExtractVideoUrl('/api/preview/video/clip', 'cut.mp4', { signal: controller.signal })
    controller.abort()
    await expect(result).rejects.toThrow(new VideoUnsupportedError('cut.mp4'))
    expect(video.hasAttribute('src')).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
  })

  it('scales proportionally and falls back to PNG when WebP encoding fails', async () => {
    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementationOnce((cb) => cb(null))
    const frame = await captureCanvasImage(document.createElement('video'), 960)
    expect(frame).toMatchObject({ width: 960, height: 540, type: 'image/png' })
    expect(frame.bytes.byteLength).toBeGreaterThan(0)
  })

  it.each(['error', 'timeout', 'no size', 'no frame'])('cleans up after %s', async (fault) => {
    if (fault === 'no size') vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(0)
    if (fault === 'no frame') vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(1)
    const result = expect(probeAndExtractVideo(new Blob(), 'broken.mp4')).rejects.toBeInstanceOf(VideoUnsupportedError)
    if (fault !== 'timeout') video.dispatchEvent(new Event(fault === 'error' ? 'error' : 'loadedmetadata'))
    await vi.advanceTimersByTimeAsync(20_000)
    await result
    released()
  })
})
