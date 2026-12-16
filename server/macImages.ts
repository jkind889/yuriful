import { imageInfo, type ImageInfo } from './imageInfo.ts'

export interface MacImage {
  name: string
  bytes: Buffer
  info: ImageInfo
}

// Attachments live for one tool call. References are opaque to the host's filesystem.
export function macImages(value: unknown): ReadonlyMap<string, MacImage> {
  const images = new Map<string, MacImage>()
  if (value === undefined) return images
  if (!Array.isArray(value) || value.length > 100) throw Error('Send at most 100 pictures per call.')
  let remaining = 32 * 1024 * 1024
  for (const entry of value) {
    const name: unknown = entry?.name
    const base64: unknown = entry?.base64
    if (typeof name !== 'string' || !name.trim() || name.length > 255 || /[\\/:<>"|?*\p{Cc}]/u.test(name) || /^\.+$/.test(name)) {
      throw Error('Each upload needs a file name without a path.')
    }
    if (typeof base64 !== 'string' || base64.length > 4 * Math.ceil(remaining / 3)) {
      throw Error('Send up to 32 MB of pictures per call.')
    }
    const bytes = Buffer.from(base64, 'base64')
    remaining -= bytes.length
    if (remaining < 0 || bytes.toString('base64') !== base64) throw Error('Check the picture size and encoding.')
    const info = imageInfo(bytes)
    if (!info) throw Error('Yuriful could not read the uploaded picture.')
    images.set('mac-' + (images.size + 1), { name, bytes, info })
  }
  return images
}
