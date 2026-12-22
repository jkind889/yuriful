import type { StoredAsset } from '../model/types.ts'
import { AssetCache } from './assets.ts'

/** The longest side, in pixels, of a picture as the phone view's board draws it: enough for one that fills a phone's screen. */
export const VIEWER_LONGEST = 1280

/** The size a picture of `width` by `height` is kept at for drawing. */
export function drawnSize(width: number, height: number, longest = VIEWER_LONGEST): { width: number; height: number } {
  const scale = Math.min(1, longest / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

/** What stands before the pixels in the formats that say here whether they move or are see-through. */
const head = (bytes: ArrayBuffer) => String.fromCharCode(...new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 32_768)))

/** The file holds more than one frame, or may. */
function moves(type: string, start: string): boolean {
  if (type === 'image/gif') return true
  if (type === 'image/png' || type === 'image/apng') return start.includes('acTL')
  if (type === 'image/webp') return start.slice(12, 16) === 'VP8X' && (start.charCodeAt(20) & 2) !== 0
  return type === 'image/avif' && start.includes('avis')
}

/** Nothing in the picture is see-through, so its copy can be a JPEG: far quicker to make than a PNG, and smaller. */
const isOpaque = (type: string, start: string): boolean => type === 'image/jpeg' || (type === 'image/png' && [0, 2].includes(start.charCodeAt(25)) && !start.includes('tRNS'))

/**
 * The pictures of a board that is only looked at. With the whole board on the screen every picture is drawn at
 * once, and a phone closes a page that holds thirty of them at their full size. A large one is drawn from a
 * smaller copy that still says how large the original is, so the board is laid out the same. The original stays
 * in the folder, where a picture opened on its own is shown from, and its bytes are let go. A picture that
 * moves is drawn from a copy of its first frame, as the editor draws it at rest.
 */
export class ViewerAssets extends AssetCache {
  private readonly names = new Map<string, StoredAsset>()

  override async load(asset: StoredAsset): Promise<HTMLImageElement> {
    const held = this.get(asset.id)
    if (held) return held
    const url = URL.createObjectURL(new Blob([asset.bytes], { type: asset.type }))
    const original = new Image()
    original.src = url
    let element: HTMLImageElement
    try {
      try {
        await original.decode()
      } catch {
        throw new Error(`${asset.name} could not be decoded as an image.`)
      }
      const { naturalWidth, naturalHeight } = original
      const size = drawnSize(naturalWidth, naturalHeight)
      const start = head(asset.bytes)
      const copy = size.width < naturalWidth || size.height < naturalHeight || moves(asset.type, start) ? await copyOf(original, size, isOpaque(asset.type, start)) : null
      element = await super.load(copy ? { ...asset, type: copy.type, bytes: await copy.arrayBuffer() } : asset)
      // The board is laid out from the original's size, whatever the copy's.
      if (copy) Object.defineProperties(element, { naturalWidth: { value: naturalWidth }, naturalHeight: { value: naturalHeight } })
    } finally {
      original.src = ''
      URL.revokeObjectURL(url)
    }
    // Named, and marked as in the folder already: a phone never sends a picture back.
    this.names.set(asset.id, { id: asset.id, name: asset.name, type: '', bytes: new ArrayBuffer(0), url: 'folder' })
    return element
  }

  override bytes(id: string): StoredAsset | undefined {
    return this.names.get(id) ?? super.bytes(id)
  }

  protected override keeps(asset: StoredAsset): StoredAsset {
    return { ...asset, bytes: new ArrayBuffer(0) }
  }
}

async function copyOf(image: HTMLImageElement, size: { width: number; height: number }, opaque: boolean): Promise<Blob | null> {
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(image, 0, 0, size.width, size.height)
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, opaque ? 'image/jpeg' : 'image/png', 0.88))
  canvas.width = canvas.height = 0 // Safari keeps a canvas's pixels until it is collected
  return blob
}
