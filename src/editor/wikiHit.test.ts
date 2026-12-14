import { describe, expect, it } from 'vitest'
import { wikiRanges, wikiTargetAt } from './wikiHit.ts'

it('raw Markdown follows real links and leaves code examples alone', () => {
  const el = card('<pre class="yp-raw">| [[A]] | `[[B]]` |</pre>')
  expect(wikiRanges(el).map(link => link.target.name)).toEqual(['A'])
})

/** A card as the scene layer draws it: `.scene-text` holding its static body. */
function card(html: string, editing = false): HTMLElement {
  const el = document.createElement('div')
  el.className = editing ? 'scene-item scene-text is-editing' : 'scene-item scene-text'
  const body = document.createElement('div')
  body.className = 'scene-text-body yuriful-prose'
  body.innerHTML = html
  el.append(body)
  document.body.append(el)
  return el
}
const found = (el: HTMLElement) => wikiRanges(el).map(({ range, target }) => [range.toString(), target])

describe('links written on a card, found in its static words', () => {
  it('1. each link in a line, brackets included, with its target', () => {
    expect(found(card('<p>See [[Pressing notes]] and [[Covers#Warm sleeves|the border]].</p>'))).toEqual([
      ['[[Pressing notes]]', { kind: 'note', name: 'Pressing notes' }],
      ['[[Covers#Warm sleeves|the border]]', { kind: 'frame', board: 'Covers', name: 'Warm sleeves' }],
    ])
  })
  it('2. a link across formatting is one range', () => {
    const [hit] = wikiRanges(card('<p>a [[Press<strong>ing</strong> <span class="yp-nowrap">notes</span>]] b</p>'))
    expect(hit?.range.toString()).toBe('[[Pressing notes]]')
  })
  it('3. lines in lists and headings count; a link never runs across lines or a Shift+Enter break', () => {
    expect(found(card('<ul><li><p>[[A]]</p></li></ul><h2>[[B]]</h2><p>[[C</p><p>]]</p><p>[[D<br>]]</p>')).map(([t]) => t)).toEqual(['[[A]]', '[[B]]'])
  })
  it('4. code is not a link', () => {
    expect(found(card('<p><code>[[A]]</code> [[B]]</p><pre><code>[[C]]</code></pre>')).map(([t]) => t)).toEqual(['[[B]]'])
  })
  it('5. a card being edited gives none', () => {
    expect(found(card('<p>[[A]]</p>', true))).toEqual([])
  })
  it('6. nothing under a point the link does not cover (jsdom lays out nothing)', () => {
    expect(wikiTargetAt(card('<p>[[A]]</p>'), 5, 5)).toBeNull()
  })
})
