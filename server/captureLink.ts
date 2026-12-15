/// <reference types="node" />
/**
 * Turns a captured link into its preview (agent canvas Slice 12; section 12.1, I2; rule 83): the page's
 * title and, when the page names one that can be fetched and is a real image, its preview picture. An
 * address that is itself a public image is captured as that picture.
 *
 * The page is fetched with the same public-only fetch as an outline image, checked again on every
 * redirect, within a size and time limit. Its HTML is read as inert text by an HTML parser: nothing in
 * it is run, rendered or followed except the preview picture's address, which goes through the same
 * fetch and must pass `imageInfo`. A page that cannot be reached still makes a capture: its title is the
 * address. Only an address that is not a valid http or https web address is refused. Node only.
 */
import { lookup as dnsLookup } from 'node:dns/promises'
import { parse, type DefaultTreeAdapterMap } from 'parse5'
import { imageInfo } from './imageInfo.ts'
import { FETCH_TIME_LIMIT_MS, fetchPublicWith, MAX_REDIRECTS, type FetchDeps } from './outlineImage.ts'

/** Why a link cannot be captured at all. The message says it in words a person can act on. */
export class CaptureLinkError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CaptureLinkError'
  }
}

export interface CapturedLink {
  /** The address as captured, normalised; the link the card points to. */
  url: string
  /** The page's title, or the address when there is none. */
  title: string
  /** The page's preview picture, already checked to be an image the editor imports. */
  image?: { bytes: Buffer; name: string }
}

/** The most a page or a picture may weigh; the same limit as an outline image. */
export const CAPTURE_SIZE_LIMIT = 32 * 1024 * 1024
/** How much of a page is read for its title and picture: these sit in its head. */
export const PAGE_READ_BYTES = 1024 * 1024
/** The longest title kept; longer ones are cut with an ellipsis. */
export const TITLE_MAX_LENGTH = 300
/** How many different preview pictures a page names are tried before giving up on a picture. */
export const MAX_IMAGE_CANDIDATES = 2

const PAGE_ACCEPT = 'text/html,application/xhtml+xml;q=0.9,image/*;q=0.8,*/*;q=0.5'

const defaultDeps: FetchDeps = {
  resolve: (host) => dnsLookup(host, { all: true, verbatim: true }),
  timeoutMs: FETCH_TIME_LIMIT_MS,
  maxRedirects: MAX_REDIRECTS,
}

/**
 * The preview of the page at `address`. Throws a `CaptureLinkError` only when the address is not a valid
 * http or https web address, or carries a user name or password; any other trouble gives a capture whose
 * title is the address and that has no picture.
 */
export async function captureLink(address: string): Promise<CapturedLink> {
  return captureLinkWith(address, defaultDeps)
}

/** `captureLink` with its dependencies given; for tests. The whole capture takes at most twice `deps.timeoutMs`. */
export async function captureLinkWith(address: string, deps: FetchDeps): Promise<CapturedLink> {
  const url = checkedAddress(address)
  const deadline = Date.now() + 2 * deps.timeoutMs
  let page
  try {
    page = await fetchPublicWith(url, CAPTURE_SIZE_LIMIT, deps, PAGE_ACCEPT)
  } catch {
    return { url, title: url }
  }
  if (imageInfo(page.bytes)) return { url, title: page.name, image: { bytes: page.bytes, name: page.name } }
  const preview = readPreview(decodePage(page.bytes.subarray(0, PAGE_READ_BYTES), page.contentType), page.url)
  const title = preview.title || url
  for (const candidate of preview.images.slice(0, MAX_IMAGE_CANDIDATES)) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) break
    try {
      const got = await fetchPublicWith(candidate, CAPTURE_SIZE_LIMIT, { ...deps, timeoutMs: Math.min(deps.timeoutMs, remaining) }, 'image/*')
      if (imageInfo(got.bytes)) return { url, title, image: { bytes: got.bytes, name: got.name } }
    } catch {
      // Not reachable or not allowed: try the next one, or capture without a picture.
    }
  }
  return { url, title }
}

/** The address as a normalised http or https URL, or a `CaptureLinkError` saying why it is not one. */
function checkedAddress(address: string): string {
  const text = address.trim()
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new CaptureLinkError(text ? `${text} is not a valid web address.` : 'The link is empty.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new CaptureLinkError(`${text} is not an http or https address. Only web pages can be captured as links.`)
  }
  if (url.username || url.password) {
    throw new CaptureLinkError('The link includes a user name or password. Remove them and capture it again.')
  }
  if (!url.hostname) throw new CaptureLinkError(`${text} is not a valid web address.`)
  return url.href
}

// ---- Reading the page ----

/** The page's bytes as text, in the charset its header or its own meta tag names, or else UTF-8. */
function decodePage(bytes: Buffer, contentType: string | undefined): string {
  const label = charsetOf(contentType) ?? sniffCharset(bytes)
  if (label) {
    try {
      return new TextDecoder(label).decode(bytes)
    } catch {
      // An unknown charset: read it as UTF-8.
    }
  }
  return new TextDecoder('utf-8').decode(bytes)
}

function charsetOf(contentType: string | undefined): string | null {
  return contentType?.match(/charset\s*=\s*"?([\w.:-]+)/i)?.[1] ?? null
}

function sniffCharset(bytes: Buffer): string | null {
  const head = bytes.subarray(0, 4096).toString('latin1')
  return head.match(/<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i)?.[1] ?? null
}

type Element = DefaultTreeAdapterMap['element']
type Node = DefaultTreeAdapterMap['node']

const HTML_NS = 'http://www.w3.org/1999/xhtml'

/** The meta names a preview picture is given under, most preferred first. */
const IMAGE_KEYS = ['og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src']
/** The meta names a title is given under, most preferred first; the page's `<title>` comes after them. */
const TITLE_KEYS = ['og:title', 'twitter:title']

interface Preview {
  title: string
  /** Absolute http or https addresses of the preview pictures the page names, in order of preference. */
  images: string[]
}

/**
 * The title and preview pictures an HTML page names, read from its parsed tree as plain text. Relative
 * picture addresses are resolved against the page's `<base>`, if any, and the final address of the page.
 */
export function readPreview(html: string, pageUrl: string): Preview {
  const meta = new Map<string, string[]>()
  const found: { title: string | null; base: string | null } = { title: null, base: null }
  const imageLinks: string[] = []

  const visit = (node: Node) => {
    if (!('tagName' in node)) {
      if ('childNodes' in node) node.childNodes.forEach(visit)
      return
    }
    const el = node as Element
    if (el.namespaceURI !== HTML_NS) return // inside svg or math: not the page's own title or meta
    if (el.tagName === 'meta') {
      const key = (attr(el, 'property') ?? attr(el, 'name'))?.trim().toLowerCase()
      const content = attr(el, 'content')
      if (key && content !== null) meta.set(key, [...(meta.get(key) ?? []), content])
    } else if (el.tagName === 'title') {
      if (found.title === null) found.title = el.childNodes.map((c) => ('value' in c && c.nodeName === '#text' ? c.value : '')).join('')
    } else if (el.tagName === 'base') {
      if (found.base === null) found.base = attr(el, 'href')
    } else if (el.tagName === 'link') {
      const rel = attr(el, 'rel')?.toLowerCase().split(/\s+/) ?? []
      const href = attr(el, 'href')
      if (rel.includes('image_src') && href) imageLinks.push(href)
    }
    // A template's contents are not part of the page; parse5 keeps them apart, so they are not visited.
    el.childNodes.forEach(visit)
  }
  visit(parse(html))

  let base = new URL(pageUrl)
  const declared = found.base === null ? null : resolveImage(found.base, base)
  if (declared) base = new URL(declared)

  const title = TITLE_KEYS.map((k) => meta.get(k)?.map(clean).find(Boolean)).find(Boolean) ?? clean(found.title ?? '')

  const images: string[] = []
  for (const raw of [...IMAGE_KEYS.flatMap((k) => meta.get(k) ?? []), ...imageLinks]) {
    const resolved = resolveImage(raw, base)
    if (resolved && !images.includes(resolved)) images.push(resolved)
  }
  return { title: title.length > TITLE_MAX_LENGTH ? `${title.slice(0, TITLE_MAX_LENGTH - 1).trimEnd()}…` : title, images }
}

function attr(el: Element, name: string): string | null {
  return el.attrs.find((a) => a.name === name)?.value ?? null
}

/** Whitespace collapsed and control characters removed. */
function clean(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000b\u000e-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim()
}

/** An address resolved against `base`, when it is http or https; null otherwise. */
function resolveImage(raw: string, base: URL): string | null {
  const text = raw.trim()
  if (!text) return null
  try {
    const url = new URL(text, base)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}
