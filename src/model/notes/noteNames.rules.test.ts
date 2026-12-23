import { describe, expect, it } from 'vitest'
import { createRng } from '../opsRules.testkit.ts'
import { noteFileName, sanitizeNoteName, suggestNoteName } from './noteNames.ts'

const FORBIDDEN_WIN_CHARS = /[<>:"/\\|?*]/
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i

describe('T1 / N8: worked examples table (note file names on Create Markdown note)', () => {
  it('row 1: Sleeve ideas -> Sleeve ideas (.md)', () => {
    expect(suggestNoteName('Sleeve ideas', new Set())).toBe('Sleeve ideas')
    expect(noteFileName('Sleeve ideas', new Set())).toBe('Sleeve ideas.md')
  })

  it('row 2: ## Pressing notes (a heading) -> Pressing notes (.md)', () => {
    expect(suggestNoteName('## Pressing notes', new Set())).toBe('Pressing notes')
    expect(noteFileName('## Pressing notes', new Set())).toBe('Pressing notes.md')
  })

  it('row 3: **Warm grain** on the cover... -> cut at 60 UTF-16 code units with formatting stripped', () => {
    const line = '**Warm grain** on the cover, like a photo left in the sun, with a thin cobalt border all the way round'
    expect(suggestNoteName(line, new Set())).toBe('Warm grain on the cover, like a photo left in the sun, with')
    expect(noteFileName(line, new Set())).toBe('Warm grain on the cover, like a photo left in the sun, with.md')
  })

  it('row 4: Ask: gatefold / single? -> Ask gatefold  single (.md)', () => {
    expect(suggestNoteName('Ask: gatefold / single?', new Set())).toBe('Ask gatefold  single')
    expect(noteFileName('Ask: gatefold / single?', new Set())).toBe('Ask gatefold  single.md')
  })

  it('row 5: Tour dates — spring "26" -> Tour dates — spring 26 (.md)', () => {
    expect(suggestNoteName('Tour dates — spring "26"', new Set())).toBe('Tour dates — spring 26')
    expect(noteFileName('Tour dates — spring "26"', new Set())).toBe('Tour dates — spring 26.md')
  })

  it('row 6: liner notes. -> liner notes (.md)', () => {
    expect(suggestNoteName('liner notes.', new Set())).toBe('liner notes')
    expect(noteFileName('liner notes.', new Set())).toBe('liner notes.md')
  })

  it('row 7: 日本語のメモ -> 日本語のメモ (.md)', () => {
    expect(suggestNoteName('日本語のメモ', new Set())).toBe('日本語のメモ')
    expect(noteFileName('日本語のメモ', new Set())).toBe('日本語のメモ.md')
  })

  it('row 8: ??? -> Note (.md)', () => {
    expect(suggestNoteName('???', new Set())).toBe('Note')
    expect(noteFileName('???', new Set())).toBe('Note.md')
  })

  it('row 9: CON (Windows reserved) -> Note (.md)', () => {
    expect(suggestNoteName('CON', new Set())).toBe('Note')
    expect(noteFileName('CON', new Set())).toBe('Note.md')
    for (const reserved of ['PRN', 'AUX', 'NUL', 'COM1', 'COM9', 'LPT1', 'LPT9', 'con', 'nul.txt', 'COM2.md']) {
      expect(suggestNoteName(reserved, new Set()), reserved).toBe('Note')
    }
  })

  it('row 10: Sleeve ideas when Sleeve ideas.md exists -> Sleeve ideas 2 (.md)', () => {
    expect(suggestNoteName('Sleeve ideas', new Set(['Sleeve ideas.md']))).toBe('Sleeve ideas 2')
    expect(noteFileName('Sleeve ideas', new Set(['Sleeve ideas.md']))).toBe('Sleeve ideas 2.md')
    expect(suggestNoteName('Sleeve ideas', new Set(['Sleeve ideas']))).toBe('Sleeve ideas 2')
  })
})

describe('N8: case-insensitive collisions, multiline notes, and sanitizeNoteName edge cases', () => {
  it('handles case-insensitive and Unicode NFC/NFD collisions (including Greek sigma, sharp s, and .md suffix variants)', () => {
    expect(suggestNoteName('Sleeve ideas', new Set(['SLEEVE IDEAS.md']))).toBe('Sleeve ideas 2')
    expect(suggestNoteName('Sleeve ideas', new Set(['sleeve ideas.MD', 'Sleeve Ideas 2.md']))).toBe('Sleeve ideas 3')
    expect(suggestNoteName('Caf\u00e9', new Set(['Cafe\u0301.md']))).toBe('Caf\u00e9 2')
    expect(suggestNoteName('straße', new Set(['STRASSE.md']))).toBe('straße 2')
    expect(suggestNoteName('οσ', new Set(['ΟΣ.md']))).toBe('οσ 2')
  })

  it('keeps legitimate name "Board" (does not confuse it with boardFileName fallback)', () => {
    expect(sanitizeNoteName('Board')).toBe('Board')
    expect(suggestNoteName('Board', new Set())).toBe('Board')
    expect(suggestNoteName('Board.', new Set())).toBe('Board')
    expect(suggestNoteName('???', new Set())).toBe('Note')
    expect(suggestNoteName('', new Set())).toBe('Note')
    expect(suggestNoteName('   \n\n  ', new Set())).toBe('Note')
  })

  it('uses the first non-empty line and strips Markdown markers and inline formatting', () => {
    expect(suggestNoteName('\n\n# First Heading\nSecond line', new Set())).toBe('First Heading')
    expect(suggestNoteName('### *Italic* and `code` and <u>under</u>', new Set())).toBe('Italic and code and under')
    expect(suggestNoteName('- [x] Order test pressing\n- [ ] Approve proof', new Set())).toBe('Order test pressing')
    expect(suggestNoteName('> Quoted thought', new Set())).toBe('Quoted thought')
    expect(suggestNoteName('Check [Discogs](https://discogs.com) listing', new Set())).toBe('Check Discogs listing')
    expect(suggestNoteName('<span data-font="Playfair Display">Tour 26</span>', new Set())).toBe('Tour 26')
    expect(suggestNoteName('IMG_2041 notes', new Set())).toBe('IMG_2041 notes')
  })

  it('enforces Windows safety, NFC, 60-char base cap, and no lone surrogates over 200 seeded random inputs', () => {
    const rng = createRng(5101)
    const tokens = [
      'abc', 'Board', 'Note', 'CON', 'PRN', 'NUL', 'COM1', 'LPT9',
      ' ', '  ', '.', '..', '#', '## ', '**', '*', '~~', '`',
      '<', '>', ':', '"', '/', '\\', '|', '?', '*',
      '\u0000', '\u001f', '\n', 'Cafe\u0301', '日本語', '🎨', '🎵',
    ]
    for (let seed = 0; seed < 200; seed++) {
      let raw = ''
      const len = rng.int(0, 30)
      for (let i = 0; i < len; i++) raw += rng.pick(tokens)
      const stem = suggestNoteName(raw, new Set())
      expect(stem.length, `seed=${seed} non-empty`).toBeGreaterThan(0)
      expect(stem.length, `seed=${seed} <= 60`).toBeLessThanOrEqual(60)
      expect(FORBIDDEN_WIN_CHARS.test(stem), `seed=${seed} no forbidden`).toBe(false)
      expect(/[. ]$/.test(stem), `seed=${seed} no trailing dot/space`).toBe(false)
      expect(stem.startsWith('.'), `seed=${seed} no leading dot`).toBe(false)
      expect(WINDOWS_RESERVED.test(stem.split('.')[0] ?? ''), `seed=${seed} not reserved`).toBe(false)
      expect(stem, `seed=${seed} NFC`).toBe(stem.normalize('NFC'))
      // No lone surrogate
      for (let i = 0; i < stem.length; i++) {
        const c = stem.charCodeAt(i)
        if (c >= 0xd800 && c <= 0xdbff) {
          const next = stem.charCodeAt(i + 1)
          expect(next >= 0xdc00 && next <= 0xdfff, `seed=${seed} valid surrogate`).toBe(true)
          i++
        } else {
          expect(c >= 0xdc00 && c <= 0xdfff, `seed=${seed} no lone low surrogate`).toBe(false)
        }
      }
    }
  })
})
