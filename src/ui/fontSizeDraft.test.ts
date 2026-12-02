import { describe, expect, it } from 'vitest'
import { committedFontSize, steppedFontSize } from './fontSizeDraft.ts'

/** What the Font size field applies when its draft is committed (F4, F5) or stepped (F6). The field itself is proven in e2e/font-size.spec.ts. */
describe('committing a Font size draft', () => {
  it('applies a finite number rounded to a whole size and held to 6..400', () => {
    expect(committedFontSize('120', 18)).toBe(120)
    expect(committedFontSize(' 30 ', 18)).toBe(30)
    expect(committedFontSize('20.4', 18)).toBe(20)
    expect(committedFontSize('20.5', 18)).toBe(21)
    expect(committedFontSize('3', 18)).toBe(6)
    expect(committedFontSize('999', 18)).toBe(400)
    expect(committedFontSize('-5', 18)).toBe(6)
    expect(committedFontSize('1e2', 18)).toBe(100)
  })

  it('discards an empty or non-numeric draft', () => {
    for (const draft of ['', '   ', 'e', '-', '.', 'abc', 'Infinity', 'NaN']) expect(committedFontSize(draft, 18)).toBeNull()
  })

  it('changes nothing when the size is what the field showed (a text scaled to 17.6 shows 18)', () => {
    expect(committedFontSize('18', 18)).toBeNull()
    expect(committedFontSize('17.6', 18)).toBeNull()
    expect(committedFontSize('400', 400)).toBeNull()
    expect(committedFontSize('999', 400)).toBeNull()
    expect(committedFontSize('6', 6)).toBeNull()
  })
})

describe('stepping the Font size field', () => {
  it('goes up or down by one from what the field shows, or from the text’s size when the draft is not a number', () => {
    expect(steppedFontSize('18', 18, 1)).toBe(19)
    expect(steppedFontSize('18', 18, -1)).toBe(17)
    expect(steppedFontSize('12', 18, 1)).toBe(13) // a draft typed but not committed
    expect(steppedFontSize('12.6', 18, -1)).toBe(12)
    expect(steppedFontSize('', 18, 1)).toBe(19)
    expect(steppedFontSize('e', 18, -1)).toBe(17)
    expect(steppedFontSize('400', 400, 1)).toBe(400)
    expect(steppedFontSize('6', 6, -1)).toBe(6)
    expect(steppedFontSize('999', 18, -1)).toBe(399)
  })
})
