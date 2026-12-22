import { newId } from '../model/id.ts'
import { isVideoMime } from '../model/types.ts'
import type { StoredAsset } from '../model/types.ts'

export function isImageFile(file: Pick<File, 'type'>): boolean {
  return file.type.startsWith('image/')
}

/** Reads the file's bytes so they can be stored independent of the File handle. */
export async function readImageFile(file: File): Promise<StoredAsset> {
  if (!isImageFile(file)) throw new Error(`${file.name || 'File'} is not an image.`)
  return { id: newId(), name: file.name || 'image', type: file.type, bytes: await file.arrayBuffer() }
}

/** What the editor needs from an asset cache (injectable so tests need no image decoding). */
export interface AssetSource {
  get(id: string): HTMLImageElement | undefined
  load(asset: StoredAsset): Promise<HTMLImageElement>
  /**
   * Registers a video (Slice V1) without decoding it: its streaming `url`, or an address made for its file
   * or bytes. Resolves with the address a player plays it from.
   */
  loadVideo(asset: StoredAsset): Promise<string>
  /** The address a video registered this session plays from. */
  videoUrl(id: string): string | undefined
  /** Proves an asset can be shown when a board opens: `loadVideo` for a video, `load` for an image. */
  decode(asset: StoredAsset): Promise<unknown>
  /**
   * The original stored form of an image loaded this session. Kept for the whole
   * session, because undo can bring back an image whose bytes another tab has since
   * pruned from storage; the next save then stores them again.
   */
  bytes(id: string): StoredAsset | undefined
  dispose(): void
}

/**
 * Decoded images keyed by asset id. Fabric objects are rebuilt from these
 * elements synchronously (undo/redo/restore), so decoding happens only once.
 */
export class AssetCache implements AssetSource {
  private entries = new Map<string, { url: string; element: HTMLImageElement; asset: StoredAsset }>()
  /** Videos by asset id; `owned` when the address was made here (and so is revoked here). */
  private videos = new Map<string, { url: string; owned: boolean; asset: StoredAsset }>()

  get(id: string): HTMLImageElement | undefined {
    return this.entries.get(id)?.element
  }

  bytes(id: string): StoredAsset | undefined {
    return this.entries.get(id)?.asset ?? this.videos.get(id)?.asset
  }

  videoUrl(id: string): string | undefined {
    return this.videos.get(id)?.url
  }

  decode(asset: StoredAsset): Promise<unknown> {
    return isVideoMime(asset.type) ? this.loadVideo(asset) : this.load(asset)
  }

  async loadVideo(asset: StoredAsset): Promise<string> {
    if (this.disposed) throw new Error('The image cache has been disposed.')
    if (!isVideoMime(asset.type)) throw new Error(`${asset.name} is not a video.`)
    const existing = this.videos.get(asset.id)
    if (existing) return existing.url
    const source = asset.blob ?? (asset.bytes.byteLength > 0 ? new Blob([asset.bytes], { type: asset.type }) : null)
    if (!asset.url && !source) throw new Error(`${asset.name} has no video data.`)
    const url = asset.url ?? URL.createObjectURL(source!)
    this.videos.set(asset.id, { url, owned: !asset.url, asset })
    return url
  }

  private disposed = false

  async load(asset: StoredAsset): Promise<HTMLImageElement> {
    if (this.disposed) throw new Error('The image cache has been disposed.')
    const existing = this.get(asset.id)
    if (existing) return existing
    const url = URL.createObjectURL(new Blob([asset.bytes], { type: asset.type }))
    const element = new Image()
    element.src = url
    try {
      await element.decode()
      if (element.naturalWidth === 0 || element.naturalHeight === 0) throw new Error('Image has no size.')
    } catch {
      URL.revokeObjectURL(url)
      throw new Error(`${asset.name} could not be decoded as an image.`)
    }
    if (this.disposed) {
      // Disposed while decoding: nothing will ever revoke this URL if it is cached now. The
      // callers check for disposal after awaiting and do nothing more.
      URL.revokeObjectURL(url)
      throw new Error('The image cache has been disposed.')
    }
    this.entries.set(asset.id, { url, element, asset: this.keeps(asset) })
    return element
  }

  /** What is kept of an asset beside its decoded picture: all of it, so a save or an undo has the bytes. */
  protected keeps(asset: StoredAsset): StoredAsset {
    return asset
  }

  dispose() {
    this.disposed = true
    for (const { url } of this.entries.values()) URL.revokeObjectURL(url)
    this.entries.clear()
    for (const { url, owned } of this.videos.values()) if (owned) URL.revokeObjectURL(url)
    this.videos.clear()
  }
}
