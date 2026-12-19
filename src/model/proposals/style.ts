import { captionBackground, frameFill, MAX_FONT_SIZE, MIN_FONT_SIZE, valuesEqual } from '../doc.ts'
import { blocksToNoteDoc, noteDocToBlocks, readNoteMarkdown } from '../notes/index.ts'
import { blocksOfText } from '../reading/blocksToMarkdown.ts'
import { heldFixedHeight } from '../paper.ts'
import { DEFAULT_FONT, DEFAULT_TEXT_COLOR, isFont } from '../richText.ts'
import { canonicalTextContent } from '../textDoc.ts'
import type { FontId, FrameRecord, ObjectRecord, TextRecord } from '../types.ts'

export interface StylePatch {
  fill?: string
  font?: FontId
  fontSize?: number
  align?: 'left' | 'center' | 'right'
  color?: string
  background?: string
  surface?: 'card' | 'bare'
}

export type StyleTarget = 'frame' | 'text' | 'caption'

export function targetOf(rec: FrameRecord | ObjectRecord): StyleTarget | null {
  if (!('type' in rec)) return 'frame'
  return rec.type !== 'text' ? null : rec.captionOf === undefined ? 'text' : 'caption'
}

/** Capture the appearance separately from position and words. */
export function styleOf(rec: FrameRecord | TextRecord): StylePatch {
  if (!('type' in rec)) return { fill: rec.fill ?? 'default' }
  return {
    font: rec.font ?? DEFAULT_FONT, fontSize: rec.fontSize, align: rec.align ?? 'left',
    color: rec.color ?? DEFAULT_TEXT_COLOR, background: rec.captionBackground ?? 'default',
    ...(rec.captionOf === undefined && { surface: rec.surface ?? 'bare' }),
  }
}

/** The same whitelist for an incoming patch and its saved proposal. Existing sizes may
 * exceed the inspector range after a transform. */
export function parseStyle(raw: unknown, target: StyleTarget, snapshot = false): StylePatch | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const entries = Object.entries(raw)
  if (!entries.length) return null
  if (target === 'frame') {
    const [key, value] = entries[0]!
    const fill = value === 'default' ? value : frameFill(value)
    return entries.length === 1 && key === 'fill' && fill ? { fill } : null
  }
  const out: StylePatch = {}
  for (const [key, value] of entries) {
    if (key === 'font' && isFont(value)) out.font = value
    else if (key === 'fontSize' && typeof value === 'number' && Number.isFinite(value) &&
      (snapshot ? value > 0 : value >= MIN_FONT_SIZE && value <= MAX_FONT_SIZE)) out.fontSize = value
    else if (key === 'align' && (value === 'left' || value === 'center' || value === 'right')) out.align = value
    else if (key === 'surface' && target === 'text' && (value === 'card' || value === 'bare')) out.surface = value
    else if (key === 'color' || key === 'background') {
      const color = key === 'color' ? captionBackground(value) : value === 'default' ? value : frameFill(value)
      if (!color) return null
      out[key] = color
    } else return null
  }
  if (snapshot && entries.length !== (target === 'text' ? 6 : 5)) return null
  if (out.surface === 'card' && out.background === 'transparent') return null
  return out
}

const FONT_CONFLICT = 'That font would remove inline formatting from the linked note. Choose another font.'

export function noteFileFontProblem(words: string, font: FontId, previous?: FontId): string | null {
  if (!words.includes('data-font')) return null
  const note = readNoteMarkdown(words)
  return valuesEqual(noteDocToBlocks(note, previous), noteDocToBlocks(note, font)) ? null : FONT_CONFLICT
}

/** Matching inline faces disappear when the editor normalizes a box font. Never let
 * that rewrite shared Markdown, including edits not yet reflected in the saved card. */
export function noteFontProblem(rec: FrameRecord | TextRecord, patch: StylePatch, read: (file: string) => string | null): string | null {
  if (!('type' in rec) || !rec.noteFile || !patch.font || patch.font === (rec.font ?? DEFAULT_FONT)) return null
  const words = read(rec.noteFile)
  if (words === null) return 'The linked note is unavailable. Its font cannot be changed.'
  const runs = blocksOfText(rec)
  if (!valuesEqual(blocksToNoteDoc(runs, rec.font), blocksToNoteDoc(runs, patch.font))) return FONT_CONFLICT
  return noteFileFontProblem(words, patch.font, rec.font)
}

/** Font metrics and paper padding can reflow neighboring cards on the next open. */
export function changesMetrics(style: StylePatch, saw: StylePatch): boolean {
  return (style.font !== undefined && style.font !== saw.font) ||
    (style.fontSize !== undefined && style.fontSize !== saw.fontSize) ||
    (style.surface !== undefined && style.surface !== saw.surface) ||
    (style.background === 'transparent' && saw.surface === 'card')
}

/** Set box defaults. Explicit inline faces and marks survive a change to the base font. */
export function styledText(rec: TextRecord, patch: StylePatch): TextRecord | null {
  const next = { ...rec }
  if (patch.font !== undefined) next.font = patch.font
  if (patch.align === 'left') delete next.align
  else if (patch.align) next.align = patch.align
  if (patch.color) next.color = patch.color
  if (patch.fontSize !== undefined) next.fontSize = patch.fontSize
  if (patch.surface === 'card') next.surface = 'card'
  if (patch.surface === 'bare' || patch.background === 'transparent') delete next.surface
  if (patch.background === 'default' || patch.background === 'transparent') delete next.captionBackground
  else if (patch.background) next.captionBackground = patch.background
  if (next.height !== undefined && (patch.fontSize !== undefined || patch.surface || patch.background === 'transparent')) {
    next.height = heldFixedHeight(next.height, next.fontSize, next.surface)
  }
  const content = canonicalTextContent(next)
  if (!content || content.text !== rec.text) return null
  delete next.font
  delete next.align
  delete next.color
  delete next.spans
  delete next.headings
  delete next.blocks
  return { ...next, ...content }
}
