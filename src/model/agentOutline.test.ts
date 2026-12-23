import { describe, expect, it } from 'vitest'
import { parseOutline, type OutlineCard, type OutlineFrame } from './agentOutline.ts'
import { blocksOfText } from './reading/blocksToMarkdown.ts'
import { canonicalTextContent, plainTextOf } from './textDoc.ts'
import type { BlockNode } from './types.ts'

/** The frames of an outline that must read; fails with the reason when it is refused. */
function frames(md: string): OutlineFrame[] {
  const out = parseOutline(md)
  if (!out.ok) throw new Error(`refused: ${out.reason}`)
  for (const f of out.frames) {
    for (const c of f.cards) {
      // Every text card is stored text content in canonical form.
      if (c.kind === 'text') expect(canonicalTextContent(c.content as unknown as Record<string, unknown>)).toStrictEqual(c.content)
    }
  }
  return out.frames
}

/** The reason an outline is refused; fails when it reads. */
function refused(md: string): string {
  const out = parseOutline(md)
  if (out.ok) throw new Error(`read: ${JSON.stringify(out.frames)}`)
  expect(out.reason).toMatch(/\.$/)
  return out.reason
}

/** A card in short: the plain words of a text card, or the image with its description and caption. */
function short(c: OutlineCard): string {
  if (c.kind === 'image') return `img ${c.source} [${c.description}]${c.caption !== undefined ? ` *${c.caption}*` : ''}`
  return `text ${c.content.text}`
}

const cards = (f: OutlineFrame) => f.cards.map(short)
const blocksOf = (c: OutlineCard): BlockNode[] => {
  if (c.kind !== 'text') throw new Error('not text')
  return blocksOfText(c.content)
}

describe('parseOutline: frames (rule 51, O3)', () => {
  it('makes a frame of each ## heading, in the order written', () => {
    const out = frames('## Mood\nWarm paper.\n\n## Type\nA serif.\n\n## Colour\nRust.')
    expect(out.map((f) => f.name)).toEqual(['Mood', 'Type', 'Colour'])
    expect(out.map(cards)).toEqual([['text Warm paper.'], ['text A serif.'], ['text Rust.']])
  })

  it('drops an optional leading # heading (the title is supplied separately)', () => {
    expect(frames('# Sleeve ideas\n\n## Mood\nWarm.').map((f) => f.name)).toEqual(['Mood'])
  })

  it('refuses a # heading anywhere but first', () => {
    expect(refused('## Mood\nWarm.\n\n# Another title')).toContain('line 4')
    expect(refused('Intro\n\n# Title\n\n## Mood')).toMatch(/before the first ## heading/)
  })

  it('refuses words before the first ## heading, and an outline without frames', () => {
    expect(refused('# Title\n\nSome intro words.\n\n## Mood\nWarm.')).toMatch(/line 3.*belongs to no frame/)
    expect(refused('- a list first\n\n## Mood')).toMatch(/the list on line 1/)
    expect(refused('# Title only')).toMatch(/no ## heading/)
    expect(refused('')).toMatch(/no ## heading/)
  })

  it('keeps an empty frame', () => {
    expect(frames('## Empty\n\n## Full\nWords.').map((f) => [f.name, f.layout, f.cards.length])).toEqual([
      ['Empty', 'column', 0],
      ['Full', 'column', 1],
    ])
  })

  it('names a frame by its plain words, spaces collapsed', () => {
    expect(frames('##   Late   night  ##\nx').map((f) => f.name)).toEqual(['Late night'])
    expect(frames('## A \\*starred\\* frame\nx').map((f) => f.name)).toEqual(['A *starred* frame'])
  })

  it('refuses a frame heading with formatting, without words, too long, or named twice', () => {
    expect(refused('## **Bold** name')).toMatch(/plain words/)
    expect(refused('## [Link](https://a.b)')).toMatch(/plain words/)
    expect(refused('##\nWords')).toMatch(/no name/)
    expect(refused(`## ${'x'.repeat(81)}`)).toMatch(/longer than 80/)
    expect(frames(`## ${'x'.repeat(80)}`)[0]!.name).toHaveLength(80)
    expect(refused('## Mood\n\n## Type\n\n## Mood')).toMatch(/two frames are named “Mood” \(lines 1 and 5\)/)
  })
})

describe('parseOutline: text cards (O1, O2)', () => {
  it('makes one card of the words before the first ### and one of each ### with what is under it', () => {
    const [f] = frames('## Paper\nIntro one.\n\nIntro two.\n\n### Why matte\nIt reads soft.\n\nIt hides prints.\n\n### Why cream\nWarmer.')
    expect(f!.cards).toHaveLength(3)
    expect(blocksOf(f!.cards[0]!)).toEqual([
      { type: 'paragraph', content: [{ text: 'Intro one.' }] },
      { type: 'paragraph', content: [{ text: 'Intro two.' }] },
    ])
    expect(blocksOf(f!.cards[1]!)).toEqual([
      { type: 'heading', level: 3, content: [{ text: 'Why matte' }] },
      { type: 'paragraph', content: [{ text: 'It reads soft.' }] },
      { type: 'paragraph', content: [{ text: 'It hides prints.' }] },
    ])
    expect(plainTextOf(blocksOf(f!.cards[2]!))).toBe('Why cream\nWarmer.')
  })

  it('keeps a list whole, in the card it is written in', () => {
    const [f] = frames('## Refs\n- one\n- two with **bold**\n  - nested\n- [x] done\n\n### Notes\n1. first\n2. second')
    expect(f!.cards).toHaveLength(2)
    expect(blocksOf(f!.cards[0]!).map((b) => b.type)).toEqual(['bulletList', 'taskList'])
    expect(blocksOf(f!.cards[1]!).map((b) => b.type)).toEqual(['heading', 'orderedList'])
  })

  it('keeps formatting the text model holds: bold, italic, strike, code, web links, quotes, code blocks, dividers', () => {
    const [f] = frames('## A\n**b** *i* ~~s~~ `c` [web](https://example.com) <u>u</u>\n\n> quoted\n\n```js\nlet x\n```\n\n---\n\nend')
    const blocks = blocksOf(f!.cards[0]!)
    expect(blocks.map((b) => b.type)).toEqual(['paragraph', 'blockquote', 'codeBlock', 'divider', 'paragraph'])
    expect(blocks[0]).toEqual({
      type: 'paragraph',
      content: [
        { text: 'b', bold: true },
        { text: ' ' },
        { text: 'i', italic: true },
        { text: ' ' },
        { text: 's', strike: true },
        { text: ' ' },
        { text: 'c', code: true },
        { text: ' ' },
        { text: 'web', url: 'https://example.com' },
        { text: ' ' },
        { text: 'u', underline: true },
      ],
    })
  })

  it('stores a plain card in compact form', () => {
    const [f] = frames('## A\nJust words.')
    expect(f!.cards[0]).toEqual({ kind: 'text', content: { text: 'Just words.' } })
  })

  it('refuses Markdown a text box would keep only as written, saying what and where', () => {
    expect(refused('## A\nok\n\n| a | b |\n| - | - |\n| 1 | 2 |')).toMatch(/text box starting on line 2 holds a table on line 4/)
    expect(refused('## A\n<div>hi</div>')).toMatch(/HTML/)
    expect(refused('## A\nwords <b>bold</b>')).toMatch(/HTML/)
    expect(refused('## A\n<!-- note -->')).toMatch(/HTML/)
    expect(refused('## A\nnote[^1]\n\n[^1]: the note')).toMatch(/footnote/)
    expect(refused('## A\n#### Deep')).toMatch(/level 4 heading on line 2 is not supported/)
    expect(refused('## A\n[x](notes/a.md)')).toMatch(/a link that is not a web address/)
    expect(refused('## A\n[x](#^abc)')).toMatch(/links to a frame with #\^/)
    expect(refused('## A\n[ref]: https://a.b')).toMatch(/link definition/)
  })

  it('refuses a card over the text bounds', () => {
    expect(refused(`## A\n${'word '.repeat(110_000)}`)).toMatch(/holds more|more words than a text box/)
  })
})

describe('parseOutline: pictures and captions (rule 51, O5)', () => {
  it('reads the bracket words as the description, and an italic line directly under as the caption', () => {
    const [f] = frames('## Light\n![Warm, low sun](sun.jpg)\n*Shot for the inner sleeve*')
    expect(f!.cards).toEqual([{ kind: 'image', source: 'sun.jpg', description: 'Warm, low sun', caption: 'Shot for the inner sleeve' }])
  })

  it('a blank line ends a caption opportunity, a hard break allows an underscore caption', () => {
    expect(cards(frames('## L\n![a](a.jpg)\n\n*cap one*')[0]!)).toEqual(['img a.jpg [a]', 'text cap one'])
    expect(cards(frames('## L\n![a](a.jpg)  \n_cap two_')[0]!)).toEqual(['img a.jpg [a] *cap two*'])
  })

  it('keeps Markdown inside the caption markers as the caption words', () => {
    expect(frames('## L\n![a](a.jpg)\n*for the **inner** sleeve*')[0]!.cards[0]).toMatchObject({ caption: 'for the **inner** sleeve' })
  })

  it('accepts web addresses and local file paths; refuses anything else', () => {
    expect(cards(frames('## L\n![x](https://example.com/a.png)\n\n![y](images/b%20c.png)')[0]!)).toEqual(['img https://example.com/a.png [x]', 'img images/b%20c.png [y]'])
    expect(frames('## L\n![x](/studio/cover.png)')[0]!.cards[0]).toMatchObject({ source: '/studio/cover.png' })
    expect(refused('## L\n![x](file:///c/a.png)')).toMatch(/neither a web address/)
    expect(refused('## L\n![x](javascript:alert(1))')).toMatch(/neither a web address/)
    expect(frames('## L\n![x](C:/studio/cover.png)')[0]!.cards[0]).toMatchObject({ source: 'C:/studio/cover.png' })
    expect(refused('## L\n![x](data:image/png;base64,AAAA)')).toMatch(/neither a web address/)
  })

  it('allows an empty description', () => {
    expect(frames('## L\n![](a.jpg)')[0]!.cards[0]).toEqual({ kind: 'image', source: 'a.jpg', description: '' })
  })

  it('splits words around a picture: words after it start a new card, in order', () => {
    const [f] = frames('## Mixed\n### Intro\nBefore.\n\n![one](1.jpg)\n*first*\n\nAfter one.\n\n![two](2.jpg)\n\n![three](3.jpg)\n*third*\n\n### Outro\nEnd.')
    expect(cards(f!)).toEqual(['text Intro\nBefore.', 'img 1.jpg [one] *first*', 'text After one.', 'img 2.jpg [two]', 'img 3.jpg [three] *third*', 'text Outro\nEnd.'])
  })

  it('treats an italic paragraph after a captioned picture, or after words, as words', () => {
    expect(cards(frames('## L\n![a](a.jpg)\n*cap*\n\n*more*')[0]!)).toEqual(['img a.jpg [a] *cap*', 'text more'])
    expect(cards(frames('## L\n![a](a.jpg)\n\nplain\n\n*italic words*')[0]!)).toEqual(['img a.jpg [a]', 'text plain\nitalic words'])
  })

  it('refuses a picture inside words, a list or a quote, by reference or with a title', () => {
    expect(refused('## L\nSee ![a](a.jpg) here')).toMatch(/line 2 must stand on a line of its own/)
    expect(refused('## L\n![a](a.jpg) and words')).toMatch(/line of its own/)
    expect(refused('## L\n![a](a.jpg)\nplain words')).toMatch(/only an italic caption/)
    expect(refused('## L\n- ![a](a.jpg)')).toMatch(/picture inside other words|Markdown Yuriful cannot keep/)
    expect(refused('## L\n- ![a](https://x.y/a.jpg)')).toMatch(/picture inside other words/)
    expect(refused('## L\n> ![a](a.jpg)')).toMatch(/text box starting on line 2/)
    expect(refused('## L\n![a][r]\n\n[r]: a.jpg')).toMatch(/by reference/)
    expect(refused('## L\n![a](a.jpg "title")')).toMatch(/has a title/)
  })

  it('refuses a caption the text model cannot keep', () => {
    expect(refused('## L\n![a](a.jpg)\n*see <b>this</b>*')).toMatch(/caption on line 2/)
  })
})

describe('parseOutline: layout (rule 55, O4)', () => {
  it('reads a layout: line under the heading, in any case', () => {
    const out = frames('## A\nlayout: grid\n\n## B\nLayout: Rows\nwords\n\n## C\nLAYOUT:masonry\n\n## D\nlayout: column\n![a](a.jpg)')
    expect(out.map((f) => f.layout)).toEqual(['grid', 'rows', 'masonry', 'column'])
  })

  it('does not count the layout line as a card', () => {
    expect(frames('## A\nlayout: grid\n\nWords.')[0]!.cards.map(short)).toEqual(['text Words.'])
  })

  it('chooses masonry when more than half the items are pictures, column otherwise', () => {
    const pic = (n: number) => `![p${n}](p${n}.jpg)\n\n`
    const words = (n: number) => `### w${n}\nx\n\n`
    const layout = (body: string) => frames(`## F\n${body}`)[0]!.layout
    expect(layout(pic(1))).toBe('masonry')
    expect(layout(pic(1) + words(1))).toBe('column')
    expect(layout(pic(1) + pic(2) + words(1))).toBe('masonry')
    expect(layout(words(1) + pic(1) + words(2) + pic(2))).toBe('column')
    expect(layout(words(1))).toBe('column')
    expect(layout('')).toBe('column')
    // A captioned picture is one item.
    expect(layout('![a](a.jpg)\n*cap*\n\n![b](b.jpg)\n*cap*\n\n### w\nx')).toBe('masonry')
  })

  it('keeps the named layout even against the guess', () => {
    expect(frames('## F\nlayout: column\n\n![a](a.jpg)\n\n![b](b.jpg)')[0]!.layout).toBe('column')
  })

  it('refuses an unknown or repeated layout', () => {
    expect(refused('## A\nlayout: freeform')).toMatch(/names no layout; use column, masonry, grid or rows/)
    expect(refused('## A\nlayout: none')).toMatch(/names no layout/)
    expect(refused('## A\nlayout:')).toMatch(/names no layout/)
    expect(refused('## A\nlayout: grid\nlayout: rows')).toMatch(/more than one layout/)
  })
})

describe('parseOutline: links to (rule 51)', () => {
  it('reads links to: lines as wires to other frames, in order', () => {
    const out = frames('## Mood\nlayout: masonry\nlinks to: Type\nlinks to: Colour\n\nWords.\n\n## Type\nLinks To:  Mood \n\n## Colour')
    expect(out.map((f) => [f.name, f.layout, f.links])).toEqual([
      ['Mood', 'masonry', ['Type', 'Colour']],
      ['Type', 'column', ['Mood']],
      ['Colour', 'column', []],
    ])
    expect(out[0]!.cards.map(short)).toEqual(['text Words.'])
  })

  it('accepts directive lines split over two paragraphs at the top', () => {
    expect(frames('## A\nlayout: grid\n\nlinks to: B\n\n## B')[0]).toMatchObject({ layout: 'grid', links: ['B'] })
  })

  it('refuses a link to no frame, to itself, twice, or with no name', () => {
    expect(refused('## A\nlinks to: Nowhere')).toMatch(/“A” links to “Nowhere”, which names no frame/)
    expect(refused('## A\nlinks to: b\n\n## B')).toMatch(/names no frame/)
    expect(refused('## A\nlinks to: A')).toMatch(/links to itself/)
    expect(refused('## A\nlinks to: B\nlinks to: B\n\n## B')).toMatch(/more than once/)
    expect(refused('## A\nlinks to:')).toMatch(/names no frame/)
  })

  it('reads words or a picture on the line straight after the directive lines', () => {
    expect(frames('## A\nlayout: grid\nlinks to: B\nand some words\n\n## B').map((f) => [f.layout, f.links, cards(f)])).toEqual([
      ['grid', ['B'], ['text and some words']],
      ['column', [], []],
    ])
    expect(frames('## A\nlayout: rows\n![a](a.jpg)\n*cap*')[0]).toMatchObject({ layout: 'rows', cards: [{ kind: 'image', source: 'a.jpg', caption: 'cap' }] })
    expect(frames('## A\nlinks to: B\n### Sub\nx\n\n## B')[0]!.cards.map(short)).toEqual(['text Sub\nx'])
  })

  it('refuses directive lines that are not directly under the heading', () => {
    expect(refused('## A\nWords first.\n\nlinks to: B\n\n## B')).toMatch(/“links to: B” line on line 4 must come directly under/)
    expect(refused('## A\n### Sub\nlayout: grid')).toMatch(/line 3 must come directly under/)
    expect(refused('## A\n![a](a.jpg)\n\nlayout: grid')).toMatch(/must come directly under/)
    expect(refused('## A\nlayout: grid\nwords\nlinks to: B\n\n## B')).toMatch(/“links to: B” line on line 4 must come directly under/)
    expect(refused('## A\nWords then\nlinks to: B\n\n## B')).toMatch(/line 3 must come directly under/)
    expect(refused('Intro\nlayout: grid\n\n## A')).toMatch(/belongs to no frame/)
  })

  it('leaves such words alone inside a list or a code block', () => {
    expect(cards(frames('## A\n- links to: elsewhere\n\n```\nlayout: grid\n```')[0]!)).toEqual(['text links to: elsewhere\nlayout: grid'])
  })
})

describe('parseOutline: a whole outline', () => {
  it('reads a realistic outline in order with every kind of card', () => {
    const md = [
      '# Night bus sleeve',
      '',
      '## Mood',
      'links to: Type',
      '',
      'Sodium light on wet glass.',
      '',
      '![Bus window at night](https://example.com/bus.jpg)',
      '*From the 2am N29*',
      '',
      '![Rain streaks](refs/rain.png)',
      '',
      '## Type',
      'layout: column',
      '',
      '### Why a grotesk',
      'It feels like transit signage.',
      '',
      '- Akzidenz',
      '- Something rounder?',
      '',
      '## Palette',
      '![Amber](refs/amber.png)',
      '',
      '![Teal](refs/teal.png)',
    ].join('\r\n')
    const out = frames(md)
    expect(out.map((f) => [f.name, f.layout, f.links, cards(f)])).toEqual([
      ['Mood', 'masonry', ['Type'], ['text Sodium light on wet glass.', 'img https://example.com/bus.jpg [Bus window at night] *From the 2am N29*', 'img refs/rain.png [Rain streaks]']],
      ['Type', 'column', [], ['text Why a grotesk\nIt feels like transit signage.\nAkzidenz\nSomething rounder?']],
      ['Palette', 'masonry', [], ['img refs/amber.png [Amber]', 'img refs/teal.png [Teal]']],
    ])
  })

  it('keeps consecutive pictures in order with their own captions', () => {
    expect(cards(frames('## P\n![Amber](a.png)\n*one*\n![Teal](t.png)\n*two*')[0]!)).toEqual(['img a.png [Amber] *one*', 'img t.png [Teal] *two*'])
  })

  it('is pure: the same outline reads the same twice', () => {
    const md = '## A\nlinks to: B\n\nwords\n\n## B\n![x](x.png)\n*c*'
    expect(parseOutline(md)).toStrictEqual(parseOutline(md))
  })
})
