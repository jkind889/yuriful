import { boardFileName, foldCase } from '../vaultNames.ts'

/** Safe `.md` file naming for notes (Spec T1, Plan N8), reusing `vaultNames.ts`. */

const BOARD_EXT = '.board.jsonl'
const NOTE_EXT = '.md'
const FALLBACK = 'Note'

/** Reuses `vaultNames.ts`'s `safeName` via `boardFileName`; no Windows reserved name contains `'B'`. */
function safeStem(raw: string): string {
  const stem = boardFileName(raw, new Set()).slice(0, -BOARD_EXT.length)
  if (stem !== 'Board') return stem
  const probe = boardFileName(String(raw).normalize('NFC').replace(/B/g, 'A'), new Set()).slice(0, -BOARD_EXT.length)
  return probe === 'Board' ? '' : stem
}

function stripLineMarkdown(line: string): string {
  let s = line.trim()
  for (let prev = ''; s !== prev; ) {
    prev = s
    s = s
      .replace(/^#{1,6}[ \t]+/, '')
      .replace(/[ \t]+#+[ \t]*$/, '')
      .replace(/^>[ \t]?/, '')
      .replace(/^[-*+][ \t]+\[[ xX]\][ \t]+/, '')
      .replace(/^[-*+][ \t]+/, '')
      .replace(/^\d{1,9}[.)][ \t]+/, '')
      .trim()
  }
  for (let prev = ''; s !== prev; ) {
    prev = s
    s = s
      .replace(/<\/?u>|<span\s+data-font="[^"]*">|<\/span>/gi, '')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*|__([^_]+)__|~~([^~]+)~~|\*([^*]+)\*/g, (_, a, b, c, d) => a ?? b ?? c ?? d ?? '')
      .replace(/(?<![\p{L}\p{N}])_([^_]+)_(?![\p{L}\p{N}])/gu, '$1')
  }
  return s
}

function firstContentLine(text: string): string {
  for (const line of String(text).split(/\r\n|\r|\n/)) {
    const cleaned = stripLineMarkdown(line)
    if (cleaned !== '') return cleaned
  }
  return ''
}

export function sanitizeNoteName(raw: string): string {
  return safeStem(raw) || FALLBACK
}

export function suggestNoteName(text: string, existingNames: ReadonlySet<string> = new Set()): string {
  const base = sanitizeNoteName(firstContentLine(text))
  const used = new Set<string>()
  for (const name of existingNames) used.add(foldCase(name.replace(/\.md$/i, '')))
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? base : `${base} ${n}`
    if (!used.has(foldCase(candidate))) return candidate
  }
}

export function noteFileName(text: string, existingNames: ReadonlySet<string> = new Set()): string {
  return `${suggestNoteName(text, existingNames)}${NOTE_EXT}`
}
