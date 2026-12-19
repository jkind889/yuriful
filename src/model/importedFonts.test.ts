import { expect, it } from 'vitest'
import { canonicalSpans, canonicalTextFormatting, isFont } from './richText.ts'
import { fontIdFromNoteAttr, fontIdToNoteAttr } from './notes/noteMarkdown.ts'
import { legacyToBlocks } from './textDoc.ts'

const face = `font-${'c'.repeat(64)}` as const

it('keeps imported face IDs on cards, rich ranges and note spans without accepting arbitrary CSS', () => {
  const spans = [{ start: 1, end: 3, font: face, bold: true }]
  expect(canonicalTextFormatting('abcdef', { font: face })).toEqual({ font: face })
  expect(canonicalSpans('abcdef', spans)).toEqual(spans)
  expect(legacyToBlocks('abcdef', { spans })[0]).toMatchObject({ content: [{ text: 'a' }, { text: 'bc', font: face }, { text: 'def' }] })
  expect(fontIdFromNoteAttr(fontIdToNoteAttr(face))).toBe(face)
  for (const invalid of ['font-missing', face + '"', face + 'a', 'serif; color: red', 'system-ui']) {
    expect(isFont(invalid)).toBe(false)
    expect(fontIdFromNoteAttr(invalid)).toBeUndefined()
  }
})

it('resolves conflicting spans without a buffer per distinct imported font', () => {
  const fonts = Array.from({ length: 4000 }, (_, i) => ({ start: i, end: 4001, font: 'font-' + i.toString(16).padStart(64, '0') }))
  const builtin = { start: 0, end: 1, font: 'serif' }
  expect(canonicalSpans('a'.repeat(4001), [...fonts, builtin])).toEqual([builtin, { ...fonts[0], start: 1 }])
})
