import type { ObjectRecord, TextRecord } from '../model/types.ts'
import { FONT_MAX_BYTES, referencedFontIds, type FontLibrary, type LibraryFont } from '../model/fontLibrary.ts'
import { isLibraryFont } from '../model/richText.ts'
import { fontStack } from './fonts.ts'

type Id = LibraryFont['id']

// Frame bitmaps render in a self-contained SVG, outside the page's FontFaceSet.
// Embed only faces actually used by this card. Neither filenames nor note text
// ever enter CSS.
const sources = new WeakMap<Document, Map<Id, Uint8Array>>()
function rule(id: Id) {
  return `.yuriful-prose[data-font="${id}"],.yuriful-prose [data-font="${id}"]{font-family:${fontStack(id)}}`
}
export function embeddedFonts(body: HTMLElement): string {
  const fonts = sources.get(body.ownerDocument)
  if (!fonts?.size) return ''
  const ids = new Set([body.dataset.font, ...Array.from(body.querySelectorAll<HTMLElement>('[data-font]'), el => el.dataset.font)])
  let css = ''
  for (const id of ids) {
    if (!isLibraryFont(id)) continue
    const bytes = fonts.get(id)
    if (!bytes) continue
    let binary = ''
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
    css += `@font-face{font-family:"${id}";src:url(data:font/ttf;base64,${btoa(binary)})}${rule(id)}`
  }
  return css
}

export class ImportedFonts {
  private readonly data = new Map<Id, Uint8Array>()
  private readonly installed = new Map<Id, FontFace>()
  private readonly unavailable = new Set<Id>()
  private readonly pending = new Map<Id, Promise<void>>()
  private readonly sheet: HTMLStyleElement
  private disposed = false
  private entries: LibraryFont[] = []
  private readonly listeners = new Set<() => void>()
  private request = 0

  constructor(private readonly storage: FontLibrary, private readonly doc: Document, private readonly reflow: () => void) {
    this.sheet = doc.createElement('style')
    sources.set(doc, this.data)
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  snapshot = () => this.entries
  ready(id: Id) { return this.installed.has(id) }

  private publish(entries: LibraryFont[]) {
    this.entries = entries
    for (const listener of this.listeners) listener()
  }

  async refresh() {
    const request = ++this.request
    const entries = await this.storage.list()
    if (this.disposed || request !== this.request) return
    this.publish(entries)
  }

  // Fetch bytes only for fonts used on this board or requested in the picker.
  async restore(objects: readonly ObjectRecord[]) {
    const ids = referencedFontIds(objects)
    if (!ids.size) return
    await this.refresh()
    for (const entry of this.entries) {
      if (!ids.has(entry.id)) continue
      try {
        await this.load(entry.id)
        ids.delete(entry.id)
      } catch { /* Keep the saved id even if the file is missing or damaged. */ }
    }
    for (const id of ids) this.unavailable.add(id)
    if (ids.size) throw Error('Missing font')
  }

  // Pasting from a different board or refreshing a linked note can introduce
  // a new face after hydration. Never retry a missing file on every keystroke.
  ensure(card: TextRecord) {
    if (!card.font && !card.spans && !card.blocks) return
    for (const id of referencedFontIds([card])) {
      if (this.ready(id) || this.pending.has(id) || this.unavailable.has(id)) continue
      void this.load(id).then(() => {
        if (!this.entries.some(entry => entry.id === id)) void this.refresh().catch(() => {})
      }, () => this.unavailable.add(id))
    }
  }

  async importFile(file: File) {
    if (!/\.(ttf|otf)$/i.test(file.name) || file.size > FONT_MAX_BYTES) throw Error('Choose a TTF or OTF file up to 16 MB.')
    const bytes = new Uint8Array(await file.arrayBuffer())
    // Reject a font the browser cannot decode before adding it to the library.
    await new FontFace('YurifulImport', bytes).load()
    if (this.disposed) return
    const entry = await this.storage.importFont(file.name, bytes)
    await this.load(entry.id, bytes)
    await this.refresh()
  }

  load(id: Id, bytes?: Uint8Array): Promise<void> {
    if (!isLibraryFont(id)) return Promise.reject(Error('Invalid font'))
    if (this.disposed || this.ready(id)) return Promise.resolve()
    const existing = this.pending.get(id)
    if (existing) return existing
    const task = this.install(id, bytes).finally(() => this.pending.delete(id))
    this.pending.set(id, task)
    return task
  }

  private async install(id: Id, bytes?: Uint8Array) {
    const data = bytes ?? await this.storage.read(id)
    const face = await new FontFace(id, new Uint8Array(data)).load()
    if (this.disposed) return
    this.doc.fonts.add(face)
    this.installed.set(id, face)
    this.data.set(id, data)
    this.unavailable.delete(id)
    if (!this.sheet.isConnected) this.doc.head.append(this.sheet)
    this.sheet.append(rule(id))
    if (this.doc.querySelector(`.yuriful-prose[data-font="${id}"],.yuriful-prose [data-font="${id}"]`)) this.reflow()
    this.publish([...this.entries])
  }

  dispose() {
    this.disposed = true
    this.sheet.remove()
    for (const face of this.installed.values()) this.doc.fonts.delete(face)
    if (sources.get(this.doc) === this.data) sources.delete(this.doc)
    this.data.clear()
    this.listeners.clear()
  }
}
