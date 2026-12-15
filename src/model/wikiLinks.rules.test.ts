/**
 * Wiki links (agent canvas Slice 14, X1, X2, X4, X5 in docs/agent-canvas-spec.md section 10.2).
 *
 * W1. `[[name]]`, `[[Folder/name]]` and `[[name.md]]` link to a note named by its path under
 *     `notes/` without `.md`; `[[Board#Frame]]` links to a frame. An optional `|label` follows
 *     (`\|` in a table). Names are trimmed; an empty name, board or frame, a bracket or a line break
 *     inside, is no link.
 * W2. In a file, code (fenced, indented, inline), raw HTML and comments hold examples, not links,
 *     and a backslash-escaped bracket is no link. Front matter, tables, quotes, lists and headings
 *     are words like any other. Offsets count a byte order mark and CRLF as written.
 * W3. A rename rewrites only the names inside the matched links, every rename at once (no
 *     cascade). Labels, `.md`, spaces inside the brackets and the spelling of a part that did not
 *     change are kept; every other byte of the file stays, BOM and CRLF included.
 * W4. Names match as file names do (`foldCase`), never by part of a name or by folder guessing.
 * W5. A card's links are offsets into its `text`; code runs, code blocks and HTML in a raw block
 *     are left out; a link may run across formatting.
 * W6. Rewriting a card keeps its formatting, headings, other words, style, place, size and note
 *     file; nothing matched gives the same object. New words take the formatting of the first
 *     character they replace.
 * W7. The note writer writes a wiki link as `[[...]]`, not escaped, whenever that reads back as the
 *     same words; otherwise it escapes it as before. A note card rewritten and its file rewritten
 *     read back as the same words.
 * W8. A rename to a target that cannot be written between the brackets rewrites nothing.
 */
import { describe, expect, it } from 'vitest'
import { createRng } from './opsRules.testkit.ts'
import { readNoteMarkdown } from './notes/noteMarkdown.ts'
import { blocksToNoteDoc, noteDocToBlocks, writeNoteMarkdown } from './notes/noteWrite.ts'
import { legacyToBlocks, plainTextOf, withBlocks } from './textDoc.ts'
import type { BlockNode, TextRecord } from './types.ts'
import { cardWikiLinks, isWikiTargetWritable, markdownWikiLinks, rewriteWikiCard, rewriteWikiMarkdown, wikiLinks } from './wikiLinks.ts'
import type { WikiRename, WikiTarget } from './wikiLinks.ts'

const note = (name: string): WikiTarget => ({ kind: 'note', name })
const frame = (board: string, name: string): WikiTarget => ({ kind: 'frame', board, name })
const renameNote = (from: string, to: string): WikiRename => ({ from: note(from), to: note(to) })
const renameFrame = (board: string, from: string, to: string): WikiRename => ({ from: frame(board, from), to: frame(board, to) })

const targets = (text: string) => wikiLinks(text).map((l) => l.target)
const tokens = (text: string, links = wikiLinks(text)) => links.map((l) => text.slice(l.start, l.end))

const base = { id: 't1', left: 40, top: 60, angle: 5, fontSize: 18, width: 240 }
const compact = (text: string, extra: Partial<TextRecord> = {}): TextRecord => ({ type: 'text', ...base, text, ...extra })
const rich = (blocks: BlockNode[], extra: Partial<TextRecord> = {}): TextRecord => withBlocks({ type: 'text', ...base, text: '', ...extra }, blocks)
const blocksOfMarkdown = (md: string) => noteDocToBlocks(readNoteMarkdown(md))

describe('W1: what is a link', () => {
  it('W1: notes by name, folder path and .md; frames by board and frame; labels', () => {
    expect(targets('See [[Pressing notes]] first')).toEqual([note('Pressing notes')])
    expect(targets('[[Tour/Pressing notes]]')).toEqual([note('Tour/Pressing notes')])
    expect(targets('[[Pressing notes.md]] and [[Pressing notes.MD|the plan]]')).toEqual([note('Pressing notes'), note('Pressing notes')])
    expect(targets('[[Moodboard#Warm sleeves]]')).toEqual([frame('Moodboard', 'Warm sleeves')])
    expect(targets('[[Moodboard#Warm sleeves|sleeves]]')).toEqual([frame('Moodboard', 'Warm sleeves')])
    expect(targets('[[Moodboard#Side #2]]')).toEqual([frame('Moodboard', 'Side #2')])
    expect(targets('| a | [[Pressing notes\\|plan]] |')).toEqual([note('Pressing notes')])
  })

  it('W1: names are trimmed; offsets cover the whole token', () => {
    const text = 'x [[  Pressing notes  ]] [[ Moodboard # Warm ]]'
    expect(targets(text)).toEqual([note('Pressing notes'), frame('Moodboard', 'Warm')])
    expect(tokens(text)).toEqual(['[[  Pressing notes  ]]', '[[ Moodboard # Warm ]]'])
    expect(wikiLinks(text)[0]).toMatchObject({ start: 2, end: 24 })
  })

  it('W1: empty parts, brackets and line breaks are no link', () => {
    for (const text of ['[[]]', '[[ ]]', '[[#Warm]]', '[[Moodboard#]]', '[[ # ]]', '[[|label]]', '[[.md]]', '[[a\nb]]', '[[a]b]]', '[a]]', '[[a]', '[ [a]]']) {
      expect(wikiLinks(text), JSON.stringify(text)).toEqual([])
    }
  })

  it('W1: the innermost token of extra brackets, and an embed, are links', () => {
    expect(tokens('[[[Pressing notes]]]')).toEqual(['[[Pressing notes]]'])
    expect(targets('![[Pressing notes]]')).toEqual([note('Pressing notes')])
    expect(tokens('[[a]][[b]]')).toEqual(['[[a]]', '[[b]]'])
  })
})

describe('W2: links in a file', () => {
  const md = (source: string) => tokens(source, markdownWikiLinks(source))

  it('W2: code, inline code, raw HTML and comments hold examples only', () => {
    const source = [
      'Real [[A]] and `[[B]]` and ``x [[C]] x``',
      '',
      '```',
      '[[D]]',
      '```',
      '',
      '    [[E]] indented code',
      '',
      '<div>',
      '[[F]]',
      '</div>',
      '',
      '<!-- [[G]] -->',
      '',
      'Inline <a title="[[H]]">x</a> and <u>[[I]]</u>',
      '',
      '> quote [[J]]',
      '> ```',
      '> [[K]]',
      '> ```',
      '',
      '- item [[L]]',
      '',
      '~~~md',
      '[[M]]',
    ].join('\n')
    expect(md(source)).toEqual(['[[A]]', '[[I]]', '[[J]]', '[[L]]'])
  })

  it('W2: an escaped bracket is no link; an escaped backslash before it is', () => {
    expect(md('\\[[A]] [[B\\]] \\\\[[C]] [[D|e\\]]')).toEqual(['[[C]]'])
  })

  it('W2: front matter, tables and headings are words like any other', () => {
    const source = '---\nrelated: "[[A]]"\n---\n# Heading [[B]]\n\n| x | y |\n|---|---|\n| [[C\\|c]] | [[Board#Frame]] |\n'
    expect(md(source)).toEqual(['[[A]]', '[[B]]', '[[C\\|c]]', '[[Board#Frame]]'])
  })

  it('W2: offsets count a byte order mark and CRLF as written', () => {
    const source = '﻿# Title\r\n\r\n`[[no]]` then [[Pressing notes]]\r\n'
    const links = markdownWikiLinks(source)
    expect(links).toHaveLength(1)
    expect(source.slice(links[0]!.start, links[0]!.end)).toBe('[[Pressing notes]]')
  })
})

describe('W3 / W4: rewriting a file', () => {
  it('W3: only the name changes; label, .md, spaces and the other bytes stay', () => {
    const source = 'See [[Pressing notes]], [[ pressing notes.md |the plan]] and [[Tracklist]].\n'
    expect(rewriteWikiMarkdown(source, [renameNote('Pressing notes', 'Proof schedule')])).toBe(
      'See [[Proof schedule]], [[ Proof schedule.md |the plan]] and [[Tracklist]].\n',
    )
  })

  it('W3: renaming a frame keeps the board as spelled; moving it to another board writes the board', () => {
    const source = '[[moodboard#Warm sleeves|warm]] [[Moodboard#Cold]]'
    expect(rewriteWikiMarkdown(source, [renameFrame('Moodboard', 'Warm sleeves', 'Hot sleeves')])).toBe('[[moodboard#Hot sleeves|warm]] [[Moodboard#Cold]]')
    expect(rewriteWikiMarkdown(source, [{ from: frame('Moodboard', 'Warm sleeves'), to: frame('Cover ideas', 'Warm sleeves') }])).toBe('[[Cover ideas#Warm sleeves|warm]] [[Moodboard#Cold]]')
    expect(rewriteWikiMarkdown('[[Moodboard#Warm]] [[Moodboard#Cold]]', [{ from: frame('Moodboard', 'Warm'), to: frame('Mood', 'Warm') }, { from: frame('Moodboard', 'Cold'), to: frame('Mood', 'Cold') }])).toBe('[[Mood#Warm]] [[Mood#Cold]]')
  })

  it('W3: renames happen at once, so a swap does not cascade', () => {
    const changes = [renameNote('A', 'B'), renameNote('B', 'A')]
    expect(rewriteWikiMarkdown('[[A]] [[B]] [[b|x]]', changes)).toBe('[[B]] [[A]] [[A|x]]')
    expect(rewriteWikiMarkdown('[[A]] [[B]]', [renameNote('A', 'B'), renameNote('B', 'C')])).toBe('[[B]] [[C]]')
  })

  it('W3: BOM, CRLF, front matter, code and untouched syntax keep every byte', () => {
    const source = '﻿---\r\ntags: [x]\r\n---\r\n# Notes  \r\n\r\n* one [[Pressing notes]]\\\r\n  two `[[Pressing notes]]`\r\n\r\n```\r\n[[Pressing notes]]\r\n```\r\n<!-- [[Pressing notes]] -->\r\nTrailing [[Pressing notes]]'
    const out = rewriteWikiMarkdown(source, [renameNote('Pressing notes', 'Proof')])
    expect(out).toBe(
      '﻿---\r\ntags: [x]\r\n---\r\n# Notes  \r\n\r\n* one [[Proof]]\\\r\n  two `[[Pressing notes]]`\r\n\r\n```\r\n[[Pressing notes]]\r\n```\r\n<!-- [[Pressing notes]] -->\r\nTrailing [[Proof]]',
    )
  })

  it('W4: names match as file names do, never by part or by folder', () => {
    const source = '[[PRESSING NOTES]] [[Pressing notes 2]] [[Tour/Pressing notes]] [[Pressing]] [[Pressing notes#Frame]]'
    expect(rewriteWikiMarkdown(source, [renameNote('Pressing notes', 'P')])).toBe('[[P]] [[Pressing notes 2]] [[Tour/Pressing notes]] [[Pressing]] [[Pressing notes#Frame]]')
    expect(rewriteWikiMarkdown('[[Café]]', [renameNote('Café', 'Bar')])).toBe('[[Bar]]')
    expect(rewriteWikiMarkdown('[[Tour/Pressing notes]]', [renameNote('tour/pressing notes', 'Tour/Proof')])).toBe('[[Tour/Proof]]')
  })

  it('W3: nothing matched gives the same string', () => {
    const source = 'No [[links]] to it'
    expect(rewriteWikiMarkdown(source, [renameNote('Other', 'X')])).toBe(source)
    expect(rewriteWikiMarkdown(source, [])).toBe(source)
  })
})

describe('W8: a target that cannot be written', () => {
  it('W8: brackets, pipes, line breaks, a # in a note or board, untrimmed or empty parts are refused', () => {
    expect(isWikiTargetWritable(note('Proof schedule'))).toBe(true)
    expect(isWikiTargetWritable(note('Tour/Proof'))).toBe(true)
    expect(isWikiTargetWritable(frame('Moodboard', 'Side #2'))).toBe(true)
    for (const t of [note(''), note(' x'), note('a]]b'), note('a|b'), note('a#b'), note('a\nb'), note('a\\'), note('x.md'), frame('a#b', 'c'), frame('a', '[c]'), frame('', 'c')]) {
      expect(isWikiTargetWritable(t), JSON.stringify(t)).toBe(false)
    }
  })

  it('W8: such a rename leaves the link as it was', () => {
    expect(rewriteWikiMarkdown('[[Moodboard#Warm]]', [renameFrame('Moodboard', 'Warm', 'Warm [old]')])).toBe('[[Moodboard#Warm]]')
  })
})

describe('W5: links on a card', () => {
  it('W5: a compact card: offsets into its text', () => {
    const card = compact('Heading\nSee [[Pressing notes]] and [[Moodboard#Warm]]', { headings: [1] })
    expect(tokens(card.text, cardWikiLinks(card))).toEqual(['[[Pressing notes]]', '[[Moodboard#Warm]]'])
  })

  it('W5: a rich card: offsets into plainTextOf, leaving out code and HTML', () => {
    const card = rich(
      blocksOfMarkdown(
        ['# Head [[A]]', '', '- one `[[B]]` and [[C]]', '  - deep [[D]]', '', '---', '', '```', '[[E]]', '```', '', '> [[F]]', '', '| x |', '|---|', '| [[G]] |', '', '<div>[[H]]</div>', '', '![pic](a.png)', '', '1. [[I]]'].join('\n'),
      ),
    )
    expect(card.blocks).toBeDefined()
    expect(card.text).toBe(plainTextOf(card.blocks!))
    expect(tokens(card.text, cardWikiLinks(card))).toEqual(['[[A]]', '[[C]]', '[[D]]', '[[F]]', '[[G]]', '[[I]]'])
  })

  it('W5: a link across formatting counts; one touching inline code does not', () => {
    const card = rich([
      { type: 'paragraph', content: [{ text: 'See [[Press' }, { text: 'ing', bold: true }, { text: ' notes]] and [[' }, { text: 'Code', code: true }, { text: ']]' }] },
    ])
    expect(cardWikiLinks(card).map((l) => l.target)).toEqual([note('Pressing notes')])
  })
})

describe('W6: rewriting a card', () => {
  it('W6: nothing matched gives the same object', () => {
    const card = compact('See [[Tracklist]]')
    expect(rewriteWikiCard(card, [renameNote('Pressing notes', 'Proof')])).toBe(card)
    expect(rewriteWikiCard(card, [])).toBe(card)
    const plain = compact('no links')
    expect(rewriteWikiCard(plain, [renameNote('Tracklist', 'X')])).toBe(plain)
  })

  it('W6: a compact card keeps headings, bold after the link, style, place and note file', () => {
    const text = 'Plan\nSee [[Pressing notes|plan]] then bold'
    const boldAt = text.indexOf('bold')
    const card = compact(text, { headings: [2], spans: [{ start: boldAt, end: boldAt + 4, bold: true }], color: '#aa3300', align: 'center', font: 'serif', noteFile: 'Card.md', frameId: 'f1', surface: 'card' })
    const out = rewriteWikiCard(card, [renameNote('Pressing notes', 'Proof schedule')])
    expect(out.text).toBe('Plan\nSee [[Proof schedule|plan]] then bold')
    const newBold = out.text.indexOf('bold')
    expect(out.spans).toEqual([{ start: newBold, end: newBold + 4, bold: true }])
    expect(out.headings).toEqual([2])
    expect({ ...out, text: card.text, spans: card.spans }).toEqual(card)
  })

  it('W6: a rich card keeps lists, quotes, code examples and formatting', () => {
    const card = rich(blocksOfMarkdown('# [[Pressing notes]]\n\n- *see* [[Pressing notes]] **now**\n\n> `[[Pressing notes]]`\n\n```\n[[Pressing notes]]\n```\n'), { noteFile: 'Card.md' })
    const out = rewriteWikiCard(card, [renameNote('Pressing notes', 'Proof')])
    expect(out.blocks).toEqual(blocksOfMarkdown('# [[Proof]]\n\n- *see* [[Proof]] **now**\n\n> `[[Pressing notes]]`\n\n```\n[[Pressing notes]]\n```\n'))
    expect(out.noteFile).toBe('Card.md')
    expect(out.text).toBe(plainTextOf(out.blocks!))
  })

  it('W6: a name across formatting: the new name takes the format of the first character it replaces', () => {
    const card = rich([{ type: 'paragraph', content: [{ text: 'See [[' }, { text: 'Press', italic: true }, { text: 'ing notes' }, { text: ']]', bold: true }, { text: ' ok' }] }])
    const out = rewriteWikiCard(card, [renameNote('Pressing notes', 'Proof')])
    expect(legacyToBlocks(out.text, { spans: out.spans, headings: out.headings }, out.font)).toEqual([
      { type: 'paragraph', content: [{ text: 'See [[' }, { text: 'Proof', italic: true }, { text: ']]', bold: true }, { text: ' ok' }] },
    ])
  })

  it('W6: a raw block on a card is rewritten as a file is', () => {
    const card = rich(blocksOfMarkdown('| x |\n|---|\n| [[Pressing notes\\|p]] `[[Pressing notes]]` |\n'))
    const out = rewriteWikiCard(card, [renameNote('Pressing notes', 'Proof')])
    expect(out.blocks).toEqual(blocksOfMarkdown('| x |\n|---|\n| [[Proof\\|p]] `[[Pressing notes]]` |\n'))
  })
})

describe('W7: the note writer and round trips', () => {
  const write = (blocks: BlockNode[]) => writeNoteMarkdown(blocksToNoteDoc(blocks))
  const para = (text: string, extra: Partial<{ bold: true }> = {}): BlockNode => ({ type: 'paragraph', content: [{ text, ...extra }] })

  it('W7: a wiki link is written as [[...]] and reads back as the same words', () => {
    for (const text of ['See [[Pressing notes]] now', '[[Tour/Pressing notes|the plan]]', '[[Moodboard#Warm sleeves]]', '[[a]] [[b]]', '[[my_note]]', '![[Pressing notes]]', '[[a]][[b]] then *x*']) {
      const md = write([para(text)])
      expect(md, text).toBe(text.replace(/\*/g, '\\*'))
      expect(blocksOfMarkdown(md), text).toEqual([para(text)])
      expect(markdownWikiLinks(md).length, text).toBe(wikiLinks(text).length)
    }
    expect(write([para('[[Pressing notes]]', { bold: true })])).toBe('**[[Pressing notes]]**')
    const runs = (...content: Array<{ text: string; url?: string; italic?: true }>): BlockNode => ({ type: 'paragraph', content })
    for (const [block, expected] of [
      [runs({ text: 'See [[a]]' }, { text: 'site', url: 'https://a.b' }), 'See \\[\\[a\\]\\][site](https://a.b)'],
      [runs({ text: 'see [[a]]', url: 'https://a.b' }), '[see \\[\\[a\\]\\]](https://a.b)'],
      [runs({ text: '[[a]] ' }, { text: 'x', italic: true }), '[[a]] *x*'],
    ] as const) {
      expect(write([block])).toBe(expected)
      expect(blocksOfMarkdown(expected)).toEqual([block])
    }
  })

  it('W7: where [[...]] would not read back as itself, it is escaped as before', () => {
    for (const text of ['[[x]](https://a.b)', '[[x]][y]', '[[_draft]]', '[[a<b]]', '[[a*b*]]', 'x\\[[a]]']) {
      const md = write([para(text)])
      expect(md, text).toContain('\\[')
      expect(blocksOfMarkdown(md), text).toEqual([para(text)])
    }
  })

  it('W7: 300 seeded lines of links and Markdown punctuation write and read back as the same words, links found in the file as on the card', () => {
    const rng = createRng(1414)
    const PIECES = ['[[Pressing notes]]', '[[a|b]]', '[[Moodboard#Warm]]', '[[x.md]]', '[[_u]]', '[[a~b]]', '[', ']', '(', ')', '*', '_', '`', '\\', '!', '#', '|', ' ', 'word', '~', '<', '&amp;', ':']
    for (let i = 0; i < 300; i++) {
      // Formatted runs never start or end with a space, and plain spaces part them: the writer's
      // handling of spaces at the edge of a mark is not what this sweep is about.
      const content = Array.from({ length: rng.int(1, 3) }, (_, n) => ({
        text: Array.from({ length: rng.int(1, 6) }, () => rng.pick(PIECES)).join('').trim(),
        ...(rng.chance(0.25) && { bold: true as const }),
        ...(rng.chance(0.2) && { italic: true as const }),
        ...(rng.chance(0.2) && { url: `https://a.b/${n}` }),
      }))
        .filter((r) => r.text !== '')
        .flatMap((r, n) => (n > 0 ? [{ text: ' ' }, r] : [r]))
      if (content.length === 0) continue
      const block = blocksOfMarkdown(write([{ type: 'paragraph', content }]))[0]!
      const text = plainTextOf([block])
      const md = write([block])
      expect(blocksOfMarkdown(md), `${text} -> ${md}`).toEqual([block])
      expect(text, md).toBe(content.map((r) => r.text).join(''))
      const fileLinks = markdownWikiLinks(md).map((l) => l.target)
      expect(fileLinks.length, `${text} -> ${md}`).toBeLessThanOrEqual(wikiLinks(text).length)
      for (const t of fileLinks) expect(wikiLinks(text).map((l) => l.target), `${text} -> ${md}`).toContainEqual(t)
    }
  })

  it('a name formatted independently of the brackets follows a rename in the file and after reopen', () => {
    for (const [source, expected] of [
      ['See [[**Proof**]]', 'See [[**Approval**]]'],
      ['[[*Pr*oof.md|the cover]]', '[[*Approval*.md|the cover]]'],
      ['[[Pr**oof**]]', '[[Approval]]'],
      ['[[P~~roo~~f]]', '[[Approval]]'],
      ['[[<u>Proof</u>]]', '[[<u>Approval</u>]]'],
      ['[[Studio#**Ink**|*front*]]', '[[Studio#**Foil**|*front*]]'],
    ] as const) {
      const changes = [renameNote('Proof', 'Approval'), renameFrame('Studio', 'Ink', 'Foil')]
      const block = blocksOfMarkdown(source)
      const file = write(block)
      expect(file).toBe(source)
      const withEdges = (line: string) => '\uFEFF# Before\r\n\r\n' + line + '\r\n\r\n' + '`[[Proof]]`'
      expect(rewriteWikiMarkdown(withEdges(file), changes)).toBe(withEdges(expected))
      expect(markdownWikiLinks(expected).map(l => l.target)).toEqual([expected.includes('Foil') ? frame('Studio', 'Foil') : note('Approval')])
      expect(plainTextOf(blocksOfMarkdown(expected))).toBe(rewriteWikiCard(rich(block), changes).text)
    }
  })

  it('W7: a note card and its file, both rewritten, read back as the same words', () => {
    const file = '﻿# Plan\r\n\r\n- see [[Pressing notes|plan]] and [[Moodboard#Warm]]\r\n- `[[Pressing notes]]`\r\n'
    const changes = [renameNote('Pressing notes', 'Proof'), renameFrame('Moodboard', 'Warm', 'Hot')]
    const card = rich(blocksOfMarkdown(file), { noteFile: 'Plan.md' })
    const rewrittenCard = rewriteWikiCard(card, changes)
    const rewrittenFile = rewriteWikiMarkdown(file, changes)
    expect(rewrittenFile).toBe('﻿# Plan\r\n\r\n- see [[Proof|plan]] and [[Moodboard#Hot]]\r\n- `[[Pressing notes]]`\r\n')
    expect(rich(blocksOfMarkdown(rewrittenFile), { noteFile: 'Plan.md' })).toEqual(rewrittenCard)
  })

  it('W7: editing one line of a note keeps the [[...]] of its other lines and writes the edited one as [[...]]', () => {
    const source = 'One [[Pressing notes]]\n\nTwo\n'
    const doc = readNoteMarkdown(source)
    const blocks = noteDocToBlocks(doc)
    blocks[1] = para('Two [[Tracklist]]')
    expect(writeNoteMarkdown(blocksToNoteDoc(blocks), doc)).toBe('One [[Pressing notes]]\n\nTwo [[Tracklist]]\n')
  })
})
