/// <reference types="node" />
/**
 * Videos in a vault folder (Video V1-B): what a video file is, which types are taken, and the byte
 * ranges a browser asks for when it plays one. Pure functions, no external programs.
 */
import { isVideoMime, VIDEO_MIME_TYPES, VIDEO_REMOTE_MAX_BYTES, VIDEO_VAULT_MAX_BYTES } from '../src/model/types.ts'
import { imageTypeOfFileName } from '../src/model/vaultNames.ts'

export { isVideoMime, VIDEO_MIME_TYPES, VIDEO_REMOTE_MAX_BYTES, VIDEO_VAULT_MAX_BYTES }
export type VideoMime = (typeof VIDEO_MIME_TYPES)[number]

/** A type as sent, without its parameters and in lower case. */
export const normalMime = (type: string): string => String(type).split(';')[0]?.trim().toLowerCase() ?? ''

/** The type a file in `assets/` is served as, from its name's extension. */
export function assetContentType(fileName: string): string {
  const image = imageTypeOfFileName(fileName)
  if (image) return image
  const lower = fileName.toLowerCase()
  if (lower.endsWith('.mp4')) return 'video/mp4'
  if (lower.endsWith('.webm')) return 'video/webm'
  return 'application/octet-stream'
}

/** The extension a video of this type is written with. */
export const videoExtension = (type: string): 'mp4' | 'webm' => (normalMime(type) === 'video/webm' ? 'webm' : 'mp4')

const printable = (b: number) => b >= 0x20 && b <= 0x7e

/**
 * The container the first bytes of a file are, or null: an ISO BMFF file (MP4) starts with an `ftyp`
 * box whose major brand is printable; a WebM file starts with the EBML magic number.
 */
export function detectVideoContainer(head: Uint8Array): VideoMime | null {
  if (head.length >= 12 && head[4] === 0x66 && head[5] === 0x74 && head[6] === 0x79 && head[7] === 0x70) {
    const size = ((head[0]! << 24) >>> 0) + (head[1]! << 16) + (head[2]! << 8) + head[3]!
    const sized = size === 0 || size === 1 || size >= 8
    if (sized && printable(head[8]!) && printable(head[9]!) && printable(head[10]!) && printable(head[11]!)) return 'video/mp4'
  }
  if (head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return 'video/webm'
  return null
}

export type RangeAnswer = { kind: 'ok'; start: number; end: number } | { kind: 'unsatisfiable' } | { kind: 'ignore' }

/**
 * A `Range` header for a file of `size` bytes, as RFC 9110 reads one byte range. Several ranges, another
 * unit or a spec that cannot be read are ignored, and the whole file is sent; a range that falls
 * outside the file cannot be satisfied (416).
 */
export function parseRangeHeader(header: string, size: number): RangeAnswer {
  const h = String(header).trim()
  if (!/^bytes=/i.test(h)) return { kind: 'ignore' }
  const spec = h.slice(6).trim()
  if (spec.includes(',')) return { kind: 'ignore' }
  const m = /^(\d*)-(\d*)$/.exec(spec)
  if (!m || (m[1] === '' && m[2] === '')) return { kind: 'ignore' }
  if (size <= 0) return { kind: 'unsatisfiable' }
  const first = m[1]!
  const last = m[2]!
  if (first === '') {
    const n = Number(last)
    if (!Number.isSafeInteger(n) || n <= 0) return { kind: 'unsatisfiable' }
    return { kind: 'ok', start: Math.max(0, size - n), end: size - 1 }
  }
  const a = Number(first)
  if (last === '') {
    if (!Number.isSafeInteger(a) || a >= size) return { kind: 'unsatisfiable' }
    return { kind: 'ok', start: a, end: size - 1 }
  }
  const b = Number(last)
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a > b || a >= size) return { kind: 'unsatisfiable' }
  return { kind: 'ok', start: a, end: Math.min(b, size - 1) }
}
