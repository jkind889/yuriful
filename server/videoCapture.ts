import http, { type IncomingMessage } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { AGENT_HEADER } from '../src/persistence/vaultApi.ts'
import { headerAgent } from './liveReading.ts'
import { detectVideoContainer, normalMime, VIDEO_REMOTE_MAX_BYTES, VIDEO_VAULT_MAX_BYTES, type VideoMime } from './videoMedia.ts'

export class VideoRefusal extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

export function videoName(raw: string, type: string) {
  return raw.replace(/^.*[\\/]/s, '').replace(/\p{Cc}/gu, '').trim().slice(0, 120) || 'Video.' + type.slice(6)
}

export function videoHeaders(req: IncomingMessage, limit = VIDEO_REMOTE_MAX_BYTES) {
  const type = normalMime(req.headers['content-type'] ?? '')
  if (type !== 'video/mp4' && type !== 'video/webm') throw new VideoRefusal('Choose an MP4 or WebM video.', 415)
  if (Number(req.headers['content-length']) > limit) throw new VideoRefusal('This video is too large.', 413)
  const raw = req.headers['x-yuriful-name']
  let name = ''
  if (typeof raw === 'string') {
    try { name = decodeURIComponent(raw) } catch { throw new VideoRefusal('Check the video file name.') }
  }
  return { type: type as VideoMime, name: videoName(name, type) }
}

/** Hold only the prefix until we can check it, including when split across network packets. */
export async function* checkedVideo(chunks: AsyncIterable<Buffer>, type: VideoMime, limit = VIDEO_REMOTE_MAX_BYTES) {
  let size = 0
  let head = Buffer.alloc(0)
  function check() {
    if (detectVideoContainer(head) !== type) throw new VideoRefusal('Choose a valid MP4 or WebM video.')
  }
  for await (const chunk of chunks) {
    size += chunk.length
    if (size > limit) throw new VideoRefusal('This video is too large.', 413)
    if (head.length < 64) {
      const prefix = chunk.subarray(0, 64 - head.length)
      head = Buffer.concat([head, prefix])
      if (head.length < 64) continue
      check()
      yield head
      if (prefix.length < chunk.length) yield chunk.subarray(prefix.length)
    } else yield chunk
  }
  if (head.length < 64) {
    check()
    yield head
  }
}

/** A phone or agent sends only the checked stream and its base name to the running writer. */
export async function sendVideo(running: { port: number; token: string }, chunks: AsyncIterable<Buffer>, type: VideoMime, name: string, agent: string, proposal?: { asset?: string }) {
  const id = proposal?.asset
  const route = id ? '/api/assets/' + encodeURIComponent(id) + '?board=new&proposal=1'
    : proposal ? '/api/preview/video' : '/api/stash/video'
  const request = http.request({
    hostname: '127.0.0.1', port: running.port, path: route, method: id ? 'PUT' : 'POST', agent: false,
    headers: { Authorization: 'Bearer ' + running.token, 'Content-Type': type, 'X-Yuriful-Name': encodeURIComponent(name), [AGENT_HEADER]: headerAgent(agent) },
  })
  request.setTimeout(120_000, () => request.destroy(Error('Video upload timed out.')))
  const answer = new Promise<{ status: number; json: Record<string, unknown> }>((resolve, reject) => {
    request.on('error', reject)
    request.once('response', response => {
      let text = ''
      response.setEncoding('utf8')
      response.on('data', chunk => { text += chunk })
      response.on('error', reject)
      response.on('end', () => {
        try { resolve({ status: response.statusCode ?? 0, json: JSON.parse(text) }) } catch (e) { reject(e) }
      })
    })
  })
  let failed: unknown
  async function* body() {
    try {
      // The vault asset route expects a JSON line before the original bytes.
      if (id) yield Buffer.from(JSON.stringify({ name, type, base: null, ids: [id] }) + '\n')
      yield* checkedVideo(chunks, type, proposal ? VIDEO_VAULT_MAX_BYTES : VIDEO_REMOTE_MAX_BYTES)
    } catch (e) {
      failed = e
      throw e
    }
  }
  try {
    const [result] = await Promise.all([answer, pipeline(body(), request)])
    return result
  } catch (e) {
    // The request this ends reports a lost connection, often before the reason arrives.
    throw failed ?? e
  }
}
