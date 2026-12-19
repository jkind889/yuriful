import { isLibraryFont } from '../model/richText.ts'
import type { BuiltinFont, FontId } from '../model/types.ts'

/**
 * The five built-in choices use fonts already on the machine.
 * Each chain lists fonts commonly preinstalled on Windows and on macOS and ends in a
 * generic family, so the exact typeface (and so where lines wrap) can differ between
 * machines. The board stores only the id, so a later build can back an id differently.
 */
export const FONT_STACKS: Readonly<Record<BuiltinFont, string>> = {
  sans: 'system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
  serif: 'Georgia, Cambria, "Times New Roman", Times, serif',
  mono: 'Consolas, "Cascadia Mono", Menlo, Monaco, "Courier New", monospace',
  hand: '"Segoe Print", "Bradley Hand", "Comic Sans MS", "Chalkboard SE", cursive',
  display: 'Impact, Haettenschweiler, "Arial Black", "Franklin Gothic Bold", sans-serif',
}

export function fontStack(font: FontId): string {
  return isLibraryFont(font) ? `"${font}", ${FONT_STACKS.sans}` : FONT_STACKS[font]
}

/** The font choice a canvas font family belongs to; anything unknown is the default. */
export function fontIdOf(family: string): FontId {
  const custom = family.split(',')[0]?.replaceAll('"', '')
  if (isLibraryFont(custom)) return custom
  for (const [id, stack] of Object.entries(FONT_STACKS) as Array<[FontId, string]>) if (stack === family) return id
  return 'sans'
}
