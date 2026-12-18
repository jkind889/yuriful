import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoredAsset } from '../model/types.ts'
import { AssetCache } from './assets.ts'

/**
 * The asset cache with the browser parts (blob URLs, image decoding) stubbed: jsdom decodes no
 * images. Only the bookkeeping of URLs and entries is tested here.
 */
const asset = (id: string): StoredAsset => ({ id, name: `${id}.png`, type: 'image/png', bytes: new Uint8Array([1]).buffer })

let created: string[]
let revoked: string[]
let decodes: Array<{ resolve: () => void }>

beforeEach(() => {
  created = []
  revoked = []
  decodes = []
  let n = 0
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
    const url = `blob:test-${++n}`
    created.push(url)
    return url
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
    revoked.push(url)
  })
  vi.stubGlobal(
    'Image',
    class {
      src = ''
      naturalWidth = 10
      naturalHeight = 20
      decode() {
        return new Promise<void>((resolve) => decodes.push({ resolve }))
      }
    },
  )
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('AssetCache', () => {
  it('keeps a decoded image and its bytes, and revokes its URL on dispose', async () => {
    const cache = new AssetCache()
    const loading = cache.load(asset('a'))
    decodes[0]!.resolve()
    const el = await loading
    expect(cache.get('a')).toBe(el)
    expect(cache.bytes('a')?.id).toBe('a')
    cache.dispose()
    expect(revoked).toEqual(created)
  })

  it('a decode that finishes after dispose revokes its URL and caches nothing', async () => {
    const cache = new AssetCache()
    const loading = cache.load(asset('late'))
    cache.dispose()
    decodes[0]!.resolve()
    await expect(loading).rejects.toThrow(/disposed/)
    expect(cache.get('late')).toBeUndefined()
    expect(revoked).toEqual(created) // every URL ever made has been revoked
    await expect(cache.load(asset('after'))).rejects.toThrow(/disposed/)
    expect(created).toHaveLength(1) // no URL is made after dispose
  })
})

describe('AssetCache: videos (Slice V1)', () => {
  const clip = (patch: Partial<StoredAsset> = {}): StoredAsset => ({ id: 'v1', name: 'clip.mp4', type: 'video/mp4', bytes: new Uint8Array([1, 2]).buffer, ...patch })

  it('decode registers a video without decoding it as an image, and keeps its stored form', async () => {
    const cache = new AssetCache()
    const v = clip()
    await expect(cache.decode(v)).resolves.toBe('blob:test-1')
    expect(decodes).toHaveLength(0)
    expect(cache.get('v1')).toBeUndefined()
    expect(cache.videoUrl('v1')).toBe('blob:test-1')
    expect(cache.bytes('v1')).toBe(v)
    // Asked again: the same address, none made.
    await expect(cache.loadVideo(v)).resolves.toBe('blob:test-1')
    expect(created).toEqual(['blob:test-1'])
  })

  it('a video that streams from a folder plays from its own address: none is made, and none is revoked', async () => {
    const cache = new AssetCache()
    await cache.decode(clip({ bytes: new ArrayBuffer(0), url: '/api/assets/clip-v1.mp4' }))
    expect(cache.videoUrl('v1')).toBe('/api/assets/clip-v1.mp4')
    cache.dispose()
    expect(created).toEqual([])
    expect(revoked).toEqual([])
  })

  it('a video made from its file is revoked on dispose', async () => {
    const cache = new AssetCache()
    await cache.decode(clip({ bytes: new ArrayBuffer(0), blob: new Blob([new Uint8Array([3])], { type: 'video/mp4' }) }))
    cache.dispose()
    expect(revoked).toEqual(['blob:test-1'])
  })

  it('a video with no bytes, file or address cannot be loaded', async () => {
    await expect(new AssetCache().decode(clip({ bytes: new ArrayBuffer(0) }))).rejects.toThrow('clip.mp4 has no video data.')
  })

  it('decode still decodes an image', async () => {
    const cache = new AssetCache()
    const loading = cache.decode(asset('a1'))
    await vi.waitFor(() => expect(decodes).toHaveLength(1))
    decodes[0]!.resolve()
    await loading
    expect(cache.get('a1')).toBeDefined()
  })
})
