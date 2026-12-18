import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import type { InferenceSession } from 'onnxruntime-node'
import { digest, weights } from './modelWeights.ts'
import { imageInfo } from './imageInfo.ts'

const require = createRequire(import.meta.url)
const canvas = () => require('@napi-rs/canvas') as typeof import('@napi-rs/canvas')
const ort = () => require('onnxruntime-node') as typeof import('onnxruntime-node')
const side = 224
const pixels = side * side
const dims = 384
const mean = [0.485, 0.456, 0.406]
const deviation = [0.229, 0.224, 0.225]
let loading: Promise<InferenceSession> | undefined

// Share one CPU session across vault requests. No import or download on startup.
export function model() {
  return loading ??= weights().then(bytes => ort().InferenceSession.create(bytes, {
    executionProviders: ['cpu'], intraOpNumThreads: 3, interOpNumThreads: 1,
  })).catch(e => {
    loading = undefined
    throw e
  })
}

export async function decode(file: string) {
  const stat = await fs.lstat(file)
  if (!stat.isFile() || stat.size > 64 * 1024 * 1024) throw Error('Picture unavailable.')
  const bytes = await fs.readFile(file)
  const meta = imageInfo(bytes)
  if (!meta || meta.width * meta.height > 120_000_000) throw Error('Picture unavailable.')
  return canvas().loadImage(bytes)
}

type Picture = Awaited<ReturnType<typeof decode>>

// Match the published DINOv2 preprocessing: shortest side 256, centre crop
// 224, RGB channels in separate planes. Composite transparency onto white.
function input(image: Picture) {
  const ctx = canvas().createCanvas(side, side).getContext('2d')
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 0, side, side)
  ctx.imageSmoothingQuality = 'high'
  const crop = Math.min(image.width, image.height) * side / 256
  ctx.drawImage(image, (image.width - crop) / 2, (image.height - crop) / 2, crop, crop, 0, 0, side, side)
  const rgba = ctx.getImageData(0, 0, side, side).data
  const values = new Float32Array(3 * pixels)
  for (let c = 0; c < 3; c++) {
    for (let p = 0; p < pixels; p++) values[c * pixels + p] = (rgba[p * 4 + c]! / 255 - mean[c]!) / deviation[c]!
  }
  return new (ort().Tensor)('float32', values, [1, 3, side, side])
}

export async function thumbnail(file: string, maxSide = 160) {
  const pic = await decode(file)
  const scale = Math.min(1, maxSide / Math.max(pic.width, pic.height))
  const out = canvas().createCanvas(Math.max(1, Math.round(pic.width * scale)), Math.max(1, Math.round(pic.height * scale)))
  out.getContext('2d').drawImage(pic, 0, 0, out.width, out.height)
  return 'data:image/webp;base64,' + (await out.encode('webp', 82)).toString('base64')
}

export function similarity(a: Float32Array, b: Float32Array) {
  let dot = 0
  for (let i = 0; i < a.length; i++) dot += a[i]! * b[i]!
  return Math.min(1, Math.max(-1, dot))
}

// The first token describes the whole picture. Unit vectors make a dot
// product the cosine similarity. Never keep the other 256 patch tokens.
async function infer(file: string) {
  const session = await model()
  const tensor = input(await decode(file))
  try {
    const result = await session.run({ pixel_values: tensor })
    const output = result.last_hidden_state!
    try {
      const vector = (output.data as Float32Array).slice(0, dims)
      const norm = Math.hypot(...vector)
      if (!Number.isFinite(norm) || !norm) throw Error('No image features.')
      return vector.map(v => v / norm)
    } finally { output.dispose() }
  } finally { tensor.dispose() }
}

const pending = new Map<string, Promise<Float32Array>>()
let queue = Promise.resolve()

// Assets are immutable. Key on file identity and change times too, for
// replacements made outside Yuriful. A partial or invalid cache is a miss.
export async function embedding(folder: string, name: string) {
  const file = path.join(folder, 'assets', name)
  const stat = await fs.lstat(file, { bigint: true })
  if (!stat.isFile()) throw Error('Picture unavailable.')
  const hash = createHash('sha256').update([digest, 'cls-v1', name, stat.size, stat.mtimeNs, stat.ctimeNs].join('/')).digest('hex')
  const dir = path.join(folder, '.yuriful', 'cache', 'vision')
  const cache = path.join(dir, hash + '.f32')
  const existing = pending.get(cache)
  if (existing) return existing
  const work = queue.then(async () => {
    try {
      const bytes = await fs.readFile(cache)
      if (bytes.length === dims * 4) {
        const vector = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length))
        if (Math.abs(Math.hypot(...vector) - 1) < 0.0001) return vector
      }
    } catch { /* rebuild below */ }
    const vector = await infer(file)
    const tmp = cache + '.' + randomUUID()
    try {
      await fs.mkdir(dir, { recursive: true })
      await fs.writeFile(tmp, vector, { flag: 'wx' })
      await fs.rename(tmp, cache)
    } catch { await fs.rm(tmp, { force:true }).catch(() => {}) }
    return vector
  }).finally(() => pending.delete(cache))
  pending.set(cache, work)
  queue = work.then(() => {}, () => {})
  return work
}
