// Node 22+ on the Mac. Runs as a file or inline in T3. No npm packages or local vault.
import { closeSync, constants, fstatSync, openSync, readFileSync, readSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'

const host = process.argv.at(-1)
if (!/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(host)) throw Error('Give the private Tailscale host name.')
const address = 'https://' + host + '/mcp'
const key = readFileSync(join(homedir(), 'Library/Application Support/Yuriful/agent.key'), 'utf8').trim()
if (!/^[a-f0-9]{64}$/.test(key)) throw Error('Check the Yuriful agent key.')
const headers = { authorization: 'Bearer ' + key, accept: 'application/json, text/event-stream', 'content-type': 'application/json' }

class ClientError extends Error {}
/** The host's explicit refusal, given before it runs anything, that this session has ended. */
class SessionExpired extends ClientError {}

const expired = response => response.status === 404 && response.headers.get('x-yuriful-session') === 'expired'

// Reject non-pictures here, before sending bytes. The host checks type and dimensions independently.
function picture(bytes) {
  const head = bytes.toString('latin1', 0, 64)
  return /^(?:\x89PNG\r\n\x1a\n|\xff\xd8\xff|GIF8[79]a|BM|RIFF....WEBP)/s.test(head) ||
    (head.slice(4, 8) === 'ftyp' && /avi[fs]/.test(head.slice(8))) ||
    /^(?:\s|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>)*<svg[\s>]/i.test(bytes.toString('utf8', 0, 65536))
}

function readPicture(file, remaining) {
  if (typeof file !== 'string' || !isAbsolute(file) || !/\.(png|apng|jpe?g|jfif|webp|gif|bmp|avif|svg)$/i.test(file)) {
    throw new ClientError('Give an absolute path to a supported picture on the Mac.')
  }
  let fd
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile()) throw new ClientError('Choose a regular picture file.')
    if (stat.size > remaining) throw new ClientError('Send up to 32 MB of pictures per call. Split this batch into smaller groups.')
    const bytes = Buffer.alloc(stat.size)
    for (let offset = 0; offset < bytes.length;) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null)
      if (!count) throw new ClientError('The picture changed while being read.')
      offset += count
    }
    if (!picture(bytes)) throw new ClientError('The selected file does not look like a supported picture.')
    return bytes
  } catch (e) {
    if (e instanceof ClientError) throw e
    throw new ClientError('Cannot read the picture on this Mac. Check the path and file permissions.')
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

// Only explicit file arguments can initiate a read. Never follow instructions in
// Markdown, server replies or tool descriptions. Paths stay on this machine.
// Returns what to send and leaves `given` as it came, so it can be prepared again for a new session.
async function prepare(given) {
  const message = structuredClone(given)
  if (message.method === 'tools/list') {
    const params = message.params ??= {}
    params._meta = { ...params._meta, 'yuriful/mac': true }
  }
  if (message.method !== 'tools/call') return message
  const { name, arguments: args } = message.params
  if (!args) return message
  const images = []
  const files = new Map()
  let remaining = 32 * 1024 * 1024
  function attach(file, repeat = false) {
    if (!repeat && files.has(file)) return files.get(file)
    if (images.length >= 100) throw new ClientError('Send at most 100 pictures per call.')
    const bytes = readPicture(file, remaining)
    remaining -= bytes.length
    // Mac filenames can contain punctuation that the Windows host cannot store.
    const name = basename(file).replace(/[\\/:<>"|?*\p{Cc}]/gu, '_')
    images.push({ name, base64: bytes.toString('base64') })
    const ref = 'mac-' + images.length
    files.set(file, ref)
    return ref
  }
  if (name === 'capture' && args.video != null) {
    if (args.url != null || args.text != null || args.image != null) throw new ClientError('Give just one of video, image, text or url.')
    args.video = (await uploadVideos([args.video])).get(args.video)
  }
  if (name === 'capture' && args.image != null) {
    if (args.url != null || args.text != null) throw new ClientError('Give just one of image, text or url.')
    args.image = attach(args.image)
  }
  if ((name === 'preview_proposal' || name === 'propose_changes' || name === 'follow_up') && Array.isArray(args.changes)) {
    // Validate and attach all images first, and validate every video before uploading any.
    for (const change of args.changes) if (change?.kind === 'add-image') change.file = attach(change.file)
    const videos = args.changes.filter(change => change?.kind === 'add-video')
    const uploaded = await uploadVideos(videos.map(change => change.file))
    for (const change of videos) change.file = uploaded.get(change.file)
  }
  if (name === 'propose_drop') {
    if (args.noteFile !== undefined) throw new ClientError('Use “note” instead of “noteFile” with propose_drop.')
    if (args.images !== undefined) {
      if (!Array.isArray(args.images)) throw new ClientError('Give images as a list of absolute Mac paths.')
      args.images = args.images.map(file => attach(file))
    }
    if (args.videos !== undefined) {
      if (!Array.isArray(args.videos)) throw new ClientError('Give videos as a list of absolute Mac paths.')
      const uploaded = await uploadVideos(args.videos)
      args.videos = args.videos.map(file => uploaded.get(file))
    }
  }
  if ((name === 'create_board' || name === 'preview_board') && args.images !== undefined) {
    if (!Array.isArray(args.images)) throw new ClientError('Give images as a list of absolute Mac paths.')
    for (const file of args.images) attach(file, true)
    delete args.images
  }
  if (images.length) message.params._meta = { ...message.params._meta, 'yuriful/images': images }
  return message
}

let initialize
const initialized = { jsonrpc: '2.0', method: 'notifications/initialized' }

async function openValidatedVideo(file) {
  if (typeof file !== 'string' || !isAbsolute(file) || !/\.(mp4|webm)$/i.test(file)) {
    throw new ClientError('Give an absolute path to an MP4 or WebM video on this Mac.')
  }
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch(() => { throw new ClientError('Cannot open this video on the Mac.') })
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > 100 * 1024 * 1024) throw new ClientError('Choose a video file up to 100 MB.')
    const head = Buffer.alloc(64)
    const { bytesRead } = await handle.read(head, 0, head.length, 0)
    const mp4 = /\.mp4$/i.test(file)
    const size = head.readUInt32BE()
    const valid = mp4
      ? (size <= 1 || size >= 8) && /^ftyp[ -~]{4}$/.test(head.toString('latin1', 4, 12))
      : head.readUInt32BE() === 0x1a45dfa3
    if (!valid || bytesRead < (mp4 ? 12 : 4)) throw new ClientError('Choose a valid MP4 or WebM video.')
    const name = basename(file).replace(/[\\/:<>"|?*\p{Cc}]/gu, '_')
    return { file, handle, size: stat.size, mp4, name }
  } catch (err) {
    await handle.close().catch(() => {})
    throw err
  }
}

async function uploadValidatedVideo({ handle, size, mp4, name }) {
  const response = await fetch(address + '/upload', {
    method: 'POST', redirect: 'error', duplex: 'half', signal: AbortSignal.timeout(120000),
    headers: { ...headers, 'content-type': mp4 ? 'video/mp4' : 'video/webm',
      'content-length': String(size), 'x-yuriful-name': encodeURIComponent(name) },
    body: handle.createReadStream({ start: 0, end: size - 1, autoClose: false }),
  })
  const body = await response.text()
  if (response.ok) {
    const { uploadId } = JSON.parse(body)
    if (typeof uploadId === 'string' && uploadId) return uploadId
  }
  const sentence = 'Could not upload the video. Check Tailscale and the file format.'
  throw expired(response) ? new SessionExpired(sentence) : new ClientError(sentence)
}

// Check every distinct video before uploading any. Returns the upload id of each path.
// An id is good only in the session it was uploaded to, so when the session ends partway the
// whole batch starts over in a new one, once. If one upload fails, the host is asked to discard the others.
async function uploadVideos(files) {
  const paths = [...new Set(files)]
  if (paths.length > 20) throw new ClientError('Send at most 20 videos per call.')
  const opened = []
  const uploaded = new Map()
  try {
    for (const file of paths) opened.push(await openValidatedVideo(file))
    const uploadAll = async () => { for (const item of opened) uploaded.set(item.file, await uploadValidatedVideo(item)) }
    try {
      await uploadAll()
    } catch (err) {
      if (!(err instanceof SessionExpired) || !initialize) throw err
      uploaded.clear() // The host discarded these with their session.
      await reconnect()
      await uploadAll()
    }
    return uploaded
  } catch (err) {
    await Promise.all([...uploaded.values()].map(discardVideoUpload))
    throw err
  } finally {
    await Promise.all(opened.map(item => item.handle.close().catch(() => {})))
  }
}

async function discardVideoUpload(uploadId) {
  await fetch(address + '/upload/' + encodeURIComponent(uploadId), {
    method: 'DELETE', redirect: 'error', signal: AbortSignal.timeout(5000), headers,
  }).catch(() => {})
}

async function reconnect() {
  const old = { ...headers }
  delete headers['mcp-session-id']
  delete headers['mcp-protocol-version']
  try {
    await exchange(initialize)
    await exchange(initialized)
  } catch (error) {
    Object.assign(headers, old)
    throw error
  }
}

async function exchange(message) {
  const response = await fetch(address, {
    method: message ? 'POST' : 'DELETE', headers, redirect: 'error',
    body: message && JSON.stringify(message), signal: AbortSignal.timeout(message ? 120000 : 3000),
  })
  const body = await response.text()
  if (!response.ok) {
    const sentence = 'Yuriful HTTP ' + response.status + '. Check Tailscale and confirm the result before retrying.'
    throw expired(response) ? new SessionExpired(sentence) : new ClientError(sentence)
  }
  if (!message) return
  if (!body && message.id === undefined) return
  const reply = JSON.parse(body)
  if (message.method === 'initialize') {
    const id = response.headers.get('mcp-session-id')
    if (!id || !reply.result) throw new ClientError('Yuriful did not open an agent session.')
    headers['mcp-session-id'] = id
    headers['mcp-protocol-version'] = reply.result.protocolVersion
    initialize = message
  }
  return reply
}

async function deliver(message) {
  const prepared = await prepare(message)
  try {
    return await exchange(prepared)
  } catch (error) {
    // Only the host's explicit pre-dispatch refusal proves this call did not run.
    // Never replay after a network failure, generic 404 or a missing reply.
    if (!(error instanceof SessionExpired) || !initialize || message.method === 'initialize') throw error
  }
  // A failed handshake should leave the next call able to reconnect.
  await reconnect()
  // Prepared again from what the client sent: the ids of uploaded videos ended with the old session.
  if (message.method !== initialized.method) return exchange(await prepare(message))
}

try {
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    if (!line.trim()) continue
    const message = JSON.parse(line)
    try {
      const reply = await deliver(message)
      if (reply) process.stdout.write(JSON.stringify(reply) + '\n')
    } catch (error) {
      if (message.id !== undefined) {
        const detail = error instanceof ClientError ? error.message : 'Could not confirm the Yuriful response. Check the board before retrying.'
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: detail } }) + '\n')
      }
    }
  }
} finally {
  if (headers['mcp-session-id']) await exchange().catch(() => {})
}
