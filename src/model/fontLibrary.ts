import type { BlockNode, ObjectRecord, TextRecord } from './types.ts'

export type LibraryFont = { id: `font-${string}`; name: string }

export type FontLibrary = {
  list(): Promise<LibraryFont[]>
  read(id: LibraryFont['id']): Promise<Uint8Array>
  importFont(name: string, bytes: Uint8Array): Promise<LibraryFont>
}

export const FONT_MAX_BYTES = 16 * 1024 * 1024

export const LIBRARY_FONT_PATTERN = /^font-[0-9a-f]{64}$/
export const isLibraryFontId = (id: unknown): id is LibraryFont['id'] =>
  typeof id === 'string' && LIBRARY_FONT_PATTERN.test(id)

/** A label only. Neither the file name nor a font's internal names are ever used as paths. */
export function fontName(file: string): string {
  const name = file.slice(0, -4).trim()
  if (!/\.[ot]tf$/i.test(file) || !name || name.length > 255 || /[\\/\p{Cc}\p{Cf}]/u.test(file)) {
    throw new Error('Choose a .ttf or .otf file.')
  }
  return name
}

/** Check the sfnt envelope and outline tables. The browser still has to decode the font. */
export function fontFormat(bytes: Uint8Array): 'ttf' | 'otf' {
  if (bytes.byteLength > FONT_MAX_BYTES) throw new Error('This font is larger than 16 MB.')
  const invalid = new Error('This file is not a valid TrueType or OpenType font.')
  if (bytes.byteLength < 12) throw invalid
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const signature = view.getUint32(0)
  if (signature !== 0x00010000 && signature !== 0x4f54544f) throw invalid
  const count = view.getUint16(4)
  const directoryEnd = 12 + count * 16
  if (count > 4095 || directoryEnd > bytes.length) throw invalid
  const tables = new Map<string, number>()
  const ranges: { offset: number; end: number }[] = []
  for (let pos = 12; pos < directoryEnd; pos += 16) {
    const tag = String.fromCharCode(...bytes.subarray(pos, pos + 4))
    const offset = view.getUint32(pos + 8)
    const length = view.getUint32(pos + 12)
    if (tables.has(tag) || offset % 4 || offset < directoryEnd || offset + length > bytes.length) throw invalid
    if (tag === 'head' && (length < 54 || view.getUint32(offset + 12) !== 0x5f0f3cf5)) throw invalid
    tables.set(tag, length)
    if (length) ranges.push({ offset, end: offset + length })
  }
  ranges.sort((a, b) => a.offset - b.offset)
  if (ranges.some((r, i) => i && ranges[i - 1]!.end > r.offset)) throw invalid
  for (const tag of ['head', 'hhea', 'hmtx', 'maxp', 'cmap', 'name']) if (!tables.get(tag)) throw invalid
  if (signature === 0x4f54544f) {
    if (!tables.get('CFF ') && !tables.get('CFF2')) throw invalid
    return 'otf'
  }
  if (!tables.has('glyf') || !tables.get('loca')) throw invalid
  return 'ttf'
}

export function referencedFontIds(objects: readonly ObjectRecord[]): Set<LibraryFont['id']> {
  const ids = new Set<LibraryFont['id']>()
  for (const card of objects) if (card.type === 'text') collectTextFonts(ids, card)
  return ids
}

export function collectTextFonts(ids: Set<LibraryFont['id']>, card: Pick<TextRecord, 'font' | 'spans' | 'blocks'>) {
  function add(font: unknown) {
    if (isLibraryFontId(font)) ids.add(font)
  }
  function walk(blocks: BlockNode[]) {
    for (const block of blocks) {
      if ('content' in block) for (const run of block.content ?? []) if ('font' in run) add(run.font)
      if ('blocks' in block) walk(block.blocks)
      if ('items' in block) for (const item of block.items) walk(item.blocks)
    }
  }
  add(card.font)
  for (const span of card.spans ?? []) add(span.font)
  if (card.blocks) walk(card.blocks)
}
