import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import type { IncomingMessage } from 'node:http'
import path from 'node:path'
import { newId } from '../src/model/id.ts'
import type { DraftVideo } from '../src/model/proposals/index.ts'
import { MAX_VIDEO_KEYFRAMES } from '../src/model/types.ts'
import type { ExtractVideoResult } from '../src/render/protocol.ts'
import { imageInfo } from './imageInfo.ts'
import { canonicalImageName } from './previewGate.ts'
import { checkedVideo, videoHeaders, VideoRefusal } from './videoCapture.ts'
import { VIDEO_VAULT_MAX_BYTES, type VideoMime } from './videoMedia.ts'

export const MAX_PROPOSAL_VIDEOS = 20
const ttl = 5 * 60_000

export async function proposalVideoHash(chunks: AsyncIterable<Buffer>, storedName: string) {
  const hash = createHash('sha256')
  for await (const chunk of chunks) hash.update(chunk)
  return hash.digest('hex') + ':' + storedName
}

interface StagedVideo {
  path: string
  name: string
  type: VideoMime
  hash: string
  size: number
  timer: NodeJS.Timeout
  claimed: boolean
}

/** Staged originals are accessible only by random handle in this running vault. */
export function previewVideos(local: string) {
  const dir = path.join(local, 'preview-videos')
  const active = new Map<string, StagedVideo>()
  function remove(file: string) {
    try { fs.rmSync(file, { force: true }) } catch {
      // An outstanding range read may still hold the file open on Windows.
      setTimeout(() => void fs.promises.rm(file, { force: true }).catch(() => {}), 1000).unref()
    }
  }
  const plain = () => fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()
  if (plain()) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile() && /^[a-f0-9-]{36}\.tmp$/.test(entry.name)) remove(path.join(dir, entry.name))
    }
  }
  function discard(id: string) {
    const video = active.get(id)
    if (!video) return
    clearTimeout(video.timer)
    active.delete(id)
    remove(video.path)
  }
  async function stage(req: IncomingMessage, limit = VIDEO_VAULT_MAX_BYTES) {
    limit = Math.min(limit, VIDEO_VAULT_MAX_BYTES)
    const { name, type } = videoHeaders(req, limit)
    const id = randomUUID()
    const file = path.join(dir, id + '.tmp')
    if (!plain()) {
      await fs.promises.mkdir(dir, { recursive: true })
      if (!plain()) throw new VideoRefusal('Cannot stage a video here.')
    }
    const handle = await fs.promises.open(file, 'wx', 0o600)
    const uploadDeadline = setTimeout(() => req.destroy(), ttl).unref()
    try {
      let size = 0
      const digest = createHash('sha256')
      try {
        for await (const chunk of checkedVideo(req.iterator({ destroyOnReturn: false }), type, limit)) {
          await handle.writeFile(chunk)
          digest.update(chunk)
          size += chunk.length
        }
      } finally {
        clearTimeout(uploadDeadline)
        await handle.close()
      }
      const hash = digest.digest('hex') + ':' + canonicalImageName(name, type)
      const timer = setTimeout(() => discard(id), ttl).unref()
      active.set(id, { path: file, type, name, hash, size, timer, claimed: false })
      return { id, hash, name, type }
    } catch (e) {
      remove(file)
      throw e
    }
  }
  return {
    stage, discard,
    stat: (id: string) => active.get(id) ?? null,
    claim(id: string) {
      const video = active.get(id)
      if (!video || video.claimed) return
      video.claimed = true
      return video
    },
  }
}

type Still = { mimeType: string; bytes: Buffer }
type Extraction = Extract<ExtractVideoResult, { ok: true }>
type Stills = Omit<Extraction, 'ok' | 'poster' | 'keyframes'> & { poster: Still; keyframes: Still[] }
export type CachedVideoExtraction = Stills & { hash: string; name: string; type: VideoMime }

export function decodedStills(result: Extraction): Stills {
  const { sourceWidth, sourceHeight, posterTimeSec, durationSec } = result
  function decode({ mimeType, dataBase64 }: Extraction['poster']) {
    const bytes = Buffer.from(dataBase64, 'base64')
    if (imageInfo(bytes)?.type !== mimeType) throw Error('Could not read a video still.')
    return { mimeType, bytes }
  }
  if (result.keyframes.length > MAX_VIDEO_KEYFRAMES || ![sourceWidth, sourceHeight, durationSec ?? 1].every(n => Number.isFinite(n) && n > 0)
    || !Number.isFinite(posterTimeSec) || posterTimeSec < 0) throw Error('Could not read the video dimensions or timing.')
  return { sourceWidth, sourceHeight, durationSec, posterTimeSec, poster: decode(result.poster), keyframes: result.keyframes.map(decode) }
}

export type VideoData = Exclude<DraftVideo, { refusal: string }>
export function videoData(asset: string, stills: Stills): VideoData {
  return {
    asset, posterAsset: newId(), keyframeAssets: stills.keyframes.map(() => newId()),
    width: stills.sourceWidth, height: stills.sourceHeight, durationSec: stills.durationSec, posterTimeSec: stills.posterTimeSec,
  }
}

export function stillAssets(video: VideoData, stills: Stills, name: string) {
  const ids = [video.posterAsset, ...video.keyframeAssets ?? []]
  const stem = name.replace(/\.[^.]*$/, '') || 'video'
  return [stills.poster, ...stills.keyframes].map(({ mimeType, bytes }, i) => ({
    id: ids[i]!, name: `${stem}-${i ? 'kf' + i : 'poster'}.${mimeType === 'image/webp' ? 'webp' : 'png'}`, type: mimeType, bytes,
  }))
}
