import { MAX_FONT_SIZE, MIN_FONT_SIZE, clamp } from '../model/doc.ts'

/** A draft as a number, or null when it is empty or not a finite number. */
function draftNumber(draft: string): number | null {
  const trimmed = draft.trim()
  const n = trimmed === '' ? NaN : Number(trimmed)
  return Number.isFinite(n) ? n : null
}

/**
 * The size a committed Font size draft applies (rules F4 and F5): a finite number rounded to a whole
 * size and held to 6..400. Null, and nothing changes, when the draft is empty or not a number, or
 * when the size is the one the field shows (`shown`).
 */
export function committedFontSize(draft: string, shown: number): number | null {
  const n = draftNumber(draft)
  if (n === null) return null
  const size = clamp(Math.round(n), MIN_FONT_SIZE, MAX_FONT_SIZE)
  return size === shown ? null : size
}

/** One step up (1) or down (-1) from what the field shows, or from the text's size (`shown`) when the draft is not a number (rule F6). */
export function steppedFontSize(draft: string, shown: number, dir: 1 | -1): number {
  const n = draftNumber(draft)
  const from = n === null ? shown : clamp(Math.round(n), MIN_FONT_SIZE, MAX_FONT_SIZE)
  return clamp(from + dir, MIN_FONT_SIZE, MAX_FONT_SIZE)
}
