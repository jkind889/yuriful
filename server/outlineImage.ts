/// <reference types="node" />
/**
 * Fetches an image an agent's outline names by address (agent canvas Slice 9; rules 54 and 83). Only
 * http and https, only up to a size limit and a time limit, and never from this machine or a private
 * network address. Every hop of a redirect is checked again: its address is parsed, its name is looked
 * up, every address the name gives must be public, and the connection is made to the address that was
 * checked, so a name cannot be looked up once as public and again as private. No credentials, cookies or
 * shared connections are sent. Node only.
 *
 * What comes back is bytes and a file name; it is not yet known to be an image. The caller checks the
 * bytes with `imageInfo`.
 */
import { lookup as dnsLookup } from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import type { Duplex } from 'node:stream'
import tls from 'node:tls'

/** Why an address could not be fetched. The message says it in words a person can act on. */
export class OutlineImageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OutlineImageError'
  }
}

export interface FetchedImage {
  bytes: Buffer
  name: string
}

/** A fetched body with the final address after redirects and the content type it was served as. */
export interface FetchedBody extends FetchedImage {
  /** The final address, after redirects, without its fragment. */
  url: string
  /** The `content-type` header, when there was one. Not trusted: the caller checks the bytes. */
  contentType?: string
}

/** The longest a whole fetch may take, redirects included. */
export const FETCH_TIME_LIMIT_MS = 15_000
/** The most redirects followed before giving up. */
export const MAX_REDIRECTS = 5

export interface ResolvedAddress {
  address: string
  family: number
}

/** What the fetch depends on, replaceable in tests so no test touches the network. */
export interface FetchDeps {
  /** Every address a host name gives. */
  resolve: (host: string) => Promise<ResolvedAddress[]>
  /** Opens the connection to an address already checked; replaces the default connection in tests. */
  connect?: (target: { address: string; family: number; port: number; host: string; secure: boolean }) => Duplex
  timeoutMs: number
  maxRedirects: number
}

const defaultDeps: FetchDeps = {
  resolve: (host) => dnsLookup(host, { all: true, verbatim: true }),
  timeoutMs: FETCH_TIME_LIMIT_MS,
  maxRedirects: MAX_REDIRECTS,
}

/**
 * Downloads the image at a public http or https address, at most `limit` bytes. Throws an
 * `OutlineImageError` saying why when the address is not allowed, cannot be reached, answers with an
 * error, is too large or takes too long.
 */
export async function fetchOutlineImage(address: string, limit: number): Promise<FetchedImage> {
  return fetchOutlineImageWith(address, limit, defaultDeps)
}

/** `fetchOutlineImage` with its dependencies given; for tests. */
export async function fetchOutlineImageWith(address: string, limit: number, deps: FetchDeps): Promise<FetchedImage> {
  const { bytes, name } = await fetchPublicWith(address, limit, deps, 'image/*')
  return { bytes, name }
}

/**
 * Downloads whatever a public http or https address serves, under the same checks, size limit and time
 * limit as `fetchOutlineImage`, asking for `accept`. Used for link previews (section 12.1, I2), whose
 * page and picture are fetched under rule 83.
 */
export async function fetchPublicWith(address: string, limit: number, deps: FetchDeps, accept: string): Promise<FetchedBody> {
  if (!Number.isFinite(limit) || limit <= 0) throw new OutlineImageError('The image size limit must be a positive number of bytes.')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs)
  try {
    let url = parseAddress(address)
    for (let hop = 0; ; hop++) {
      const target = await checkedTarget(url, deps, controller.signal)
      const result = await request(url, target, limit, accept, deps, controller.signal)
      if (result.kind === 'body') {
        return { bytes: result.bytes, name: imageName(url), url: url.href, ...(result.contentType ? { contentType: result.contentType } : {}) }
      }
      if (hop >= deps.maxRedirects) throw new OutlineImageError(`${address} redirected more than ${deps.maxRedirects} times.`)
      url = parseAddress(result.location, url)
    }
  } catch (e) {
    if (controller.signal.aborted) throw new OutlineImageError(`${address} took longer than ${deps.timeoutMs / 1000} seconds to download.`)
    throw e
  } finally {
    clearTimeout(timer)
  }
}

function parseAddress(text: string, base?: URL): URL {
  let url: URL
  try {
    url = new URL(text, base)
  } catch {
    throw new OutlineImageError(base ? `${base.href} redirected to an address that is not valid: ${text}` : `${text} is not a valid web address.`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new OutlineImageError(`${url.href} is not an http or https address. Images can only be fetched over http or https.`)
  }
  if (url.username || url.password) throw new OutlineImageError(`${redact(url)} includes a user name or password. Images can only be fetched from public addresses without sign-in.`)
  url.hash = ''
  return url
}

function redact(url: URL): string {
  const copy = new URL(url.href)
  copy.username = ''
  copy.password = ''
  return copy.href
}

/** The host of a URL without the brackets an IPv6 address is written in. */
function hostOf(url: URL): string {
  const host = url.hostname
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
}

async function checkedTarget(url: URL, deps: FetchDeps, signal: AbortSignal): Promise<ResolvedAddress> {
  const host = hostOf(url)
  const family = net.isIP(host)
  if (family) {
    if (!isPublicAddress(host)) throw notPublic(url, host)
    return { address: host, family }
  }
  const lower = host.toLowerCase().replace(/\.$/, '')
  if (lower === 'localhost' || lower.endsWith('.localhost')) throw notPublic(url, host)
  let found: ResolvedAddress[]
  try {
    found = await untilAborted(deps.resolve(host), signal)
  } catch (e) {
    if (signal.aborted) throw e
    throw new OutlineImageError(`Could not find ${host}. Check the address.`)
  }
  if (found.length === 0) throw new OutlineImageError(`Could not find ${host}. Check the address.`)
  const blocked = found.find((a) => !isPublicAddress(a.address))
  if (blocked) throw notPublic(url, blocked.address)
  return found[0]!
}

/** A promise that rejects as soon as the signal aborts, for work (a name lookup) that cannot be cancelled. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new OutlineImageError('aborted'))
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new OutlineImageError('aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

function notPublic(url: URL, address: string): OutlineImageError {
  return new OutlineImageError(`${url.href} points to ${address}, which is this computer or a private network. Images can only be fetched from public addresses.`)
}

type Response = { kind: 'body'; bytes: Buffer; contentType?: string } | { kind: 'redirect'; location: string }

function request(url: URL, target: ResolvedAddress, limit: number, accept: string, deps: FetchDeps, signal: AbortSignal): Promise<Response> {
  return new Promise((resolve, reject) => {
    const secure = url.protocol === 'https:'
    const host = hostOf(url)
    const port = url.port ? Number(url.port) : secure ? 443 : 80
    const connect = deps.connect ?? openConnection
    const options: https.RequestOptions = {
      method: 'GET',
      host,
      port,
      defaultPort: secure ? 443 : 80,
      path: `${url.pathname}${url.search}`,
      signal,
      headers: { accept, 'accept-encoding': 'identity', 'user-agent': 'Yuriful' },
      // No agent: a fresh connection, opened to the address that was checked, never to a second lookup of
      // the name, and never shared or kept alive.
      createConnection: (() => connect({ ...target, port, host, secure })) as unknown as https.RequestOptions['createConnection'],
    }
    const req = (secure ? https : http).request(options, (res) => {
      const status = res.statusCode ?? 0
      if (status >= 300 && status < 400 && status !== 304) {
        res.resume()
        req.destroy()
        const location = res.headers.location
        if (!location) reject(new OutlineImageError(`${url.href} redirected without saying where to.`))
        else resolve({ kind: 'redirect', location })
        return
      }
      if (status < 200 || status >= 300) {
        res.resume()
        req.destroy()
        reject(new OutlineImageError(`${url.href} answered with an error (${status}${res.statusMessage ? ` ${res.statusMessage}` : ''}).`))
        return
      }
      const tooLarge = () => new OutlineImageError(`The image at ${url.href} is larger than the ${formatBytes(limit)} limit.`)
      const declared = Number(res.headers['content-length'])
      if (Number.isFinite(declared) && declared > limit) {
        req.destroy()
        reject(tooLarge())
        return
      }
      const chunks: Buffer[] = []
      let size = 0
      let done = false
      res.on('data', (chunk: Buffer) => {
        if (done) return
        size += chunk.length
        if (size > limit) {
          done = true
          req.destroy()
          reject(tooLarge())
          return
        }
        chunks.push(chunk)
      })
      res.on('end', () => {
        if (done) return
        done = true
        if (!res.complete) reject(new OutlineImageError(`The download from ${url.href} stopped before it finished.`))
        else {
          const contentType = res.headers['content-type']
          resolve({ kind: 'body', bytes: Buffer.concat(chunks, size), ...(contentType ? { contentType } : {}) })
        }
      })
      res.on('error', (e) => {
        if (done) return
        done = true
        reject(signal.aborted ? e : new OutlineImageError(`The download from ${url.href} stopped before it finished.`))
      })
      res.on('aborted', () => {
        if (done) return
        done = true
        reject(new OutlineImageError(`The download from ${url.href} stopped before it finished.`))
      })
    })
    req.on('error', (e) => {
      if (signal.aborted) reject(e)
      else reject(new OutlineImageError(`Could not connect to ${host}: ${(e as Error).message}`))
    })
    req.end()
  })
}

/**
 * Opens a connection to a checked address. Over https the certificate is checked against the host name
 * from the address (or the IP address when the address names one), as a browser would.
 */
function openConnection(target: { address: string; port: number; host: string; secure: boolean }): Duplex {
  if (!target.secure) return net.connect({ host: target.address, port: target.port })
  return tls.connect({
    host: target.address,
    port: target.port,
    servername: net.isIP(target.host) ? undefined : target.host,
    ALPNProtocols: ['http/1.1'],
  })
}

function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${+(n / (1024 * 1024)).toFixed(1)} MB`
  if (n >= 1024) return `${+(n / 1024).toFixed(1)} KB`
  return `${n} bytes`
}

/** A file name for the image: the last part of the final address's path, or "image" when it has none. */
export function imageName(url: URL): string {
  const last = url.pathname.split('/').filter(Boolean).pop() ?? ''
  let name: string
  try {
    name = decodeURIComponent(last)
  } catch {
    name = last
  }
  // eslint-disable-next-line no-control-regex
  name = name.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, '').trim().replace(/^\.+/, '')
  if (name.length > 120) {
    const dot = name.lastIndexOf('.')
    const ext = dot > 0 && name.length - dot <= 10 ? name.slice(dot) : ''
    name = name.slice(0, 120 - ext.length) + ext
  }
  return name || 'image'
}

// ---- Which addresses are public ----

const blockedV4: Array<[string, number]> = [
  ['0.0.0.0', 8], // this network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // shared address space (carrier NAT)
  ['127.0.0.0', 8], // this computer
  ['169.254.0.0', 16], // link-local, including cloud metadata
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relay
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved and broadcast
]

const blockedV6: Array<[string, number]> = [
  ['::', 128], // unspecified
  ['::1', 128], // this computer
  ['::', 96], // IPv4-compatible (deprecated)
  ['100::', 64], // discard
  ['2001::', 32], // Teredo
  ['2001:db8::', 32], // documentation
  ['64:ff9b:1::', 48], // local-use NAT64
  ['2001:10::', 28], // ORCHID
  ['2001:20::', 28], // ORCHIDv2
  ['fc00::', 7], // unique local (private)
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local (deprecated)
  ['ff00::', 8], // multicast
]

const blockList = new net.BlockList()
for (const [address, prefix] of blockedV4) blockList.addSubnet(address, prefix, 'ipv4')
for (const [address, prefix] of blockedV6) blockList.addSubnet(address, prefix, 'ipv6')

/**
 * Whether an IP address is on the public internet: not this computer, a private or link-local network,
 * or a reserved, documentation or multicast range. An IPv6 address that carries an IPv4 address (mapped,
 * NAT64 or 6to4) is judged by the IPv4 address it carries. Anything that is not an IP address is not public.
 */
export function isPublicAddress(address: string): boolean {
  const zone = address.indexOf('%')
  if (zone >= 0) return false // a zone names a local interface
  const family = net.isIP(address)
  if (family === 4) return !blockList.check(address, 'ipv4')
  if (family !== 6) return false
  const words = ipv6Words(address)
  if (!words) return false
  const embedded = embeddedIpv4(words)
  if (embedded) return isPublicAddress(embedded)
  return !blockList.check(address, 'ipv6')
}

/** The eight 16-bit words of an IPv6 address, or null when it cannot be read. */
function ipv6Words(address: string): number[] | null {
  let text = address.toLowerCase()
  const tail: number[] = []
  const dotted = text.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/)
  if (dotted) {
    const parts = dotted[2]!.split('.').map(Number)
    if (parts.some((p) => p > 255)) return null
    tail.push((parts[0]! << 8) | parts[1]!, (parts[2]! << 8) | parts[3]!)
    text = dotted[1]!.endsWith('::') ? dotted[1]! : dotted[1]!.slice(0, -1)
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const read = (s: string) => (s ? s.split(':').map((h) => parseInt(h, 16)) : [])
  const head = read(halves[0]!)
  const rest = halves.length === 2 ? read(halves[1]!) : []
  const fill = 8 - tail.length - head.length - rest.length
  if (halves.length === 1 ? fill !== 0 : fill < 0) return null
  const words = [...head, ...new Array<number>(halves.length === 2 ? fill : 0).fill(0), ...rest, ...tail]
  return words.length === 8 && words.every((w) => Number.isInteger(w) && w >= 0 && w <= 0xffff) ? words : null
}

/** The IPv4 address an IPv6 address carries, if it is IPv4-mapped, NAT64 or 6to4. */
function embeddedIpv4(w: number[]): string | null {
  const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`
  const zeros = (from: number, to: number) => w.slice(from, to).every((x) => x === 0)
  if (zeros(0, 5) && w[5] === 0xffff) return v4(w[6]!, w[7]!) // ::ffff:a.b.c.d
  if (w[0] === 0x64 && w[1] === 0xff9b && zeros(2, 6)) return v4(w[6]!, w[7]!) // 64:ff9b::/96
  if (w[0] === 0x2002) return v4(w[1]!, w[2]!) // 6to4
  return null
}
