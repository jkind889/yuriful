import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TextRecord } from '../model/types.ts'
import { applyCardStyle, effectiveCardWidth, inArrangedFrame, isDrawn, liveCardWidth, minCardWidth, noWrapRanges, renderCardBody, resetTypography } from './sceneLayer.ts'
import type { CardSource } from './sceneLayer.ts'

// Rule L5 of the Slice 8 plan: a card of a frame that keeps it arranged wraps as a drawn box (its least
// width its widest character), with nothing stored and no drawn minimum height. Layout is simulated
// as 10 px per character, as in sceneLayer.test.ts.

const origGetComputedStyle = window.getComputedStyle
const origGetBoundingClientRect = Element.prototype.getBoundingClientRect
const origGetClientRects = Range.prototype.getClientRects

beforeEach(() => {
  resetTypography()
  vi.spyOn(window, 'getComputedStyle').mockImplementation(((el: Element) => {
    const base = origGetComputedStyle(el)
    if (el.classList.contains('yuriful-prose')) return { ...base, display: 'flow-root', lineHeight: '20px' } as CSSStyleDeclaration
    return { ...base, lineHeight: '20px' } as CSSStyleDeclaration
  }) as typeof window.getComputedStyle)
  Element.prototype.getBoundingClientRect = function () {
    return { x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 20, width: 400, height: 20, toJSON() {} } as DOMRect
  }
  Range.prototype.getClientRects = function () {
    const len = this.toString().length
    const rect = { x: 0, y: 0, left: 0, top: 0, right: len * 10, bottom: 20, width: len * 10, height: 20, toJSON() {} } as DOMRect
    return Object.assign([rect], { item: (i: number) => (i === 0 ? rect : null) }) as unknown as DOMRectList
  }
})

afterEach(() => {
  window.getComputedStyle = origGetComputedStyle
  Element.prototype.getBoundingClientRect = origGetBoundingClientRect
  Range.prototype.getClientRects = origGetClientRects
  vi.restoreAllMocks()
  resetTypography()
})

/** A click-made card (no drawn minimum height) holding a 12-letter word, stored narrower than it. */
const clickCard: CardSource = { text: 'Photomontage inspiration', fontSize: 24, width: 50 }

describe('Rule L5: the measuring functions of a card in an arranged frame', () => {
  it('a click-made card is drawn at least as wide as its longest word; in an arranged frame, its widest character', () => {
    expect(minCardWidth(clickCard, document)).toBe(120)
    expect(minCardWidth({ ...clickCard, inLayout: true }, document)).toBe(10)
  })

  it('the live width of a member is its stored width; out of the frame it widens to its longest word again', () => {
    expect(liveCardWidth({ ...clickCard, inLayout: true }, document)).toBe(50)
    expect(liveCardWidth(clickCard, document)).toBe(120)
  })

  it('a member built from its record is drawn at its stored width (the plain-sans widening of a click-made card does not count)', () => {
    expect(effectiveCardWidth({ ...clickCard, inLayout: true }, document)).toBe(50)
    expect(effectiveCardWidth(clickCard, document)).toBe(120)
  })

  it('a member is cut where a drawn box of the same width is cut', () => {
    const asDrawn = noWrapRanges({ ...clickCard, minHeight: 0 }, document)
    expect(noWrapRanges({ ...clickCard, inLayout: true }, document)).toEqual(asDrawn)
  })

  it('a member wraps as a drawn box (`is-drawn`) but takes no drawn minimum height', () => {
    const member = document.createElement('div')
    renderCardBody(member, { ...clickCard, inLayout: true })
    expect(member.classList.contains('is-drawn')).toBe(true)
    expect(member.style.minHeight).toBe('')
    const loose = document.createElement('div')
    renderCardBody(loose, clickCard)
    expect(loose.classList.contains('is-drawn')).toBe(false)
    // Leaving the frame: the same body, styled again from the unmarked record, wraps between words again.
    applyCardStyle(member, clickCard)
    expect(member.classList.contains('is-drawn')).toBe(false)
  })

  it('a drawn box is drawn the same in or out of an arranged frame', () => {
    const drawn: CardSource = { ...clickCard, minHeight: 40 }
    expect(minCardWidth({ ...drawn, inLayout: true }, document)).toBe(minCardWidth(drawn, document))
    expect(noWrapRanges({ ...drawn, inLayout: true }, document)).toEqual(noWrapRanges(drawn, document))
    const a = document.createElement('div')
    const b = document.createElement('div')
    renderCardBody(a, { ...drawn, inLayout: true })
    renderCardBody(b, drawn)
    expect(a.outerHTML).toBe(b.outerHTML)
  })

  it('a code block already wraps anywhere: its least width is the same in or out of an arranged frame', () => {
    const code: CardSource = { text: 'const longName = 1', fontSize: 16, width: 60, blocks: [{ type: 'codeBlock', text: 'const longName = 1' }] }
    expect(minCardWidth({ ...code, inLayout: true }, document)).toBe(minCardWidth(code, document))
    expect(noWrapRanges({ ...code, inLayout: true }, document)).toEqual(noWrapRanges(code, document))
  })

  it('inArrangedFrame marks only a card of an arranged frame, and never changes the record it is given', () => {
    const rec: TextRecord = { id: 't', type: 'text', left: 0, top: 0, angle: 0, ...clickCard, frameId: 'f' }
    const marked = inArrangedFrame(rec, new Set(['f']))
    expect(marked.inLayout).toBe(true)
    expect(isDrawn(marked)).toBe(true)
    expect('inLayout' in rec).toBe(false)
    expect(inArrangedFrame(rec, new Set(['g']))).toBe(rec)
    const loose: TextRecord = { ...rec, frameId: undefined }
    expect(inArrangedFrame(loose, new Set(['f']))).toBe(loose)
  })
})
