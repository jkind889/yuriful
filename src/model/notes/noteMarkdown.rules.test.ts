import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createRng } from '../opsRules.testkit.ts'
import type { BlockNode, FontId } from '../types.ts'
import { canonicalNoteBlocks, readNoteMarkdown } from './noteMarkdown.ts'
import { blocksToNoteDoc, stripFrameLinks, writeNoteMarkdown } from './noteWrite.ts'
import { MAX_NOTE_BYTES, isHardBreak } from './types.ts'
import type { NoteBlock, NoteDocument, NoteInline, NoteRun } from './types.ts'

/** Count lines changed between `a` and `b` via exact LCS on lines. */
function diffLineCount(a: string, b: string): { removed: number; added: number } {
  const xs = a.split(/\r\n|\n/)
  const ys = b.split(/\r\n|\n/)
  let s = 0
  while (s < xs.length && s < ys.length && xs[s] === ys[s]) s++
  let ex = xs.length
  let ey = ys.length
  while (ex > s && ey > s && xs[ex - 1] === ys[ey - 1]) {
    ex--
    ey--
  }
  const mx = xs.slice(s, ex)
  const my = ys.slice(s, ey)
  const dp: number[][] = Array.from({ length: mx.length + 1 }, () => new Array<number>(my.length + 1).fill(0))
  for (let i = mx.length - 1; i >= 0; i--) {
    for (let j = my.length - 1; j >= 0; j--) {
      dp[i]![j] = mx[i] === my[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!)
    }
  }
  const common = dp[0]![0]!
  return { removed: mx.length - common, added: my.length - common }
}

describe('T2 / N2 / N3 / N5: worked examples table (how formatted text is written into the file)', () => {
  it('row 1: bold and italic -> **Warm grain** on the cover, *not* glossy', () => {
    const doc: NoteDocument = {
      blocks: [
        {
          type: 'paragraph',
          content: [
            { text: 'Warm grain', bold: true },
            { text: ' on the cover, ' },
            { text: 'not', italic: true },
            { text: ' glossy' },
          ],
        },
      ],
    }
    const md = writeNoteMarkdown(doc)
    expect(md).toBe('**Warm grain** on the cover, *not* glossy')
    expect(canonicalNoteBlocks(readNoteMarkdown(md).blocks)).toEqual(canonicalNoteBlocks(doc.blocks))
  })

  it('row 2: underline -> <u>Final</u> order by Friday', () => {
    const doc: NoteDocument = {
      blocks: [{ type: 'paragraph', content: [{ text: 'Final', underline: true }, { text: ' order by Friday' }] }],
    }
    const md = writeNoteMarkdown(doc)
    expect(md).toBe('<u>Final</u> order by Friday')
    expect(canonicalNoteBlocks(readNoteMarkdown(md).blocks)).toEqual(canonicalNoteBlocks(doc.blocks))
  })

  it('row 3: strikethrough -> ~~Gatefold~~ single sleeve (and single tilde stays literal)', () => {
    const doc: NoteDocument = {
      blocks: [{ type: 'paragraph', content: [{ text: 'Gatefold', strike: true }, { text: ' single sleeve' }] }],
    }
    const md = writeNoteMarkdown(doc)
    expect(md).toBe('~~Gatefold~~ single sleeve')
    expect(canonicalNoteBlocks(readNoteMarkdown(md).blocks)).toEqual(canonicalNoteBlocks(doc.blocks))

    // Single tilde (~100 ms~) must NOT be parsed as strikethrough (N1)
    const tilde = readNoteMarkdown('About ~100 ms~ delay')
    expect(tilde.blocks).toHaveLength(1)
    expect(tilde.blocks[0]!.type).toBe('paragraph')
    if (tilde.blocks[0]!.type === 'paragraph') {
      expect(tilde.blocks[0]!.content).toEqual([{ text: 'About ~100 ms~ delay' }])
    }
  })

  it('row 4: font range -> <span data-font="Playfair Display">Tour 26</span> (accepts both FontId and display name on read)', () => {
    const doc: NoteDocument = {
      blocks: [{ type: 'paragraph', content: [{ text: 'Tour 26', font: 'display' }] }],
    }
    const md = writeNoteMarkdown(doc)
    expect(md).toBe('<span data-font="Playfair Display">Tour 26</span>')

    // Read accepts both Playfair Display and FontId 'display'
    const fromDisplay = readNoteMarkdown('<span data-font="Playfair Display">Tour 26</span>')
    const fromId = readNoteMarkdown('<span data-font="display">Tour 26</span>')
    expect(canonicalNoteBlocks(fromDisplay.blocks)).toEqual(canonicalNoteBlocks(doc.blocks))
    expect(canonicalNoteBlocks(fromId.blocks)).toEqual(canonicalNoteBlocks(doc.blocks))
  })

  it('row 5: bold and underlined -> <u>**Final**</u>', () => {
    const doc: NoteDocument = {
      blocks: [{ type: 'paragraph', content: [{ text: 'Final', bold: true, underline: true }] }],
    }
    const md = writeNoteMarkdown(doc)
    expect(md).toBe('<u>**Final**</u>')
    expect(canonicalNoteBlocks(readNoteMarkdown(md).blocks)).toEqual(canonicalNoteBlocks(doc.blocks))
  })

  it('row 6: heading 2 -> ## Pressing notes', () => {
    const doc: NoteDocument = {
      blocks: [{ type: 'heading', level: 2, content: [{ text: 'Pressing notes' }] }],
    }
    const md = writeNoteMarkdown(doc)
    expect(md).toBe('## Pressing notes')
    expect(canonicalNoteBlocks(readNoteMarkdown(md).blocks)).toEqual(canonicalNoteBlocks(doc.blocks))
  })

  it('row 7: ticked and unticked checklist items -> - [x] Order test pressing and - [ ] Approve proof', () => {
    const doc: NoteDocument = {
      blocks: [
        {
          type: 'taskList',
          items: [
            { checked: true, blocks: [{ type: 'paragraph', content: [{ text: 'Order test pressing' }] }] },
            { checked: false, blocks: [{ type: 'paragraph', content: [{ text: 'Approve proof' }] }] },
          ],
        },
      ],
    }
    const md = writeNoteMarkdown(doc)
    expect(md).toBe('- [x] Order test pressing\n- [ ] Approve proof')
    expect(canonicalNoteBlocks(readNoteMarkdown(md).blocks)).toEqual(canonicalNoteBlocks(doc.blocks))
  })

  it('row 8: two lines made with Shift+Enter -> two plain lines (and preserves existing break styles)', () => {
    const doc: NoteDocument = {
      blocks: [
        {
          type: 'paragraph',
          content: [{ text: 'First line' }, { type: 'hardBreak' }, { text: 'Second line' }],
        },
      ],
    }
    const md = writeNoteMarkdown(doc)
    expect(md).toBe('First line\nSecond line')

    // Reading plain newline, two-spaces, and backslash hard breaks preserves their style
    const readNewline = readNoteMarkdown('First line\nSecond line')
    const readSpaces = readNoteMarkdown('First line  \nSecond line')
    const readSlash = readNoteMarkdown('First line\\\nSecond line')
    for (const [parsed, expectedStyle] of [
      [readNewline, 'newline'],
      [readSpaces, 'two-spaces'],
      [readSlash, 'backslash'],
    ] as const) {
      expect(parsed.blocks).toHaveLength(1)
      const p = parsed.blocks[0]!
      expect(p.type).toBe('paragraph')
      if (p.type === 'paragraph') {
        const br = p.content?.find(isHardBreak)
        expect(br?.style).toBe(expectedStyle)
      }
    }
    // Rewriting with an edit to line 2 keeps line 1's break style intact
    const editedSpaces = structuredClone(readSpaces)
    if (editedSpaces.blocks[0]!.type === 'paragraph') {
      editedSpaces.blocks[0]!.content![2] = { text: 'Second edited' }
    }
    expect(writeNoteMarkdown(editedSpaces, readSpaces)).toBe('First line  \nSecond edited')
  })

  it('row 9: empty paragraph used as spacing -> one blank line', () => {
    const doc: NoteDocument = {
      blocks: [
        { type: 'paragraph', content: [{ text: 'First' }] },
        { type: 'paragraph' },
        { type: 'paragraph', content: [{ text: 'Second' }] },
      ],
    }
    expect(writeNoteMarkdown(doc)).toBe('First\n\nSecond')
  })

  it('row 10: bold ending in a space moves space outside -> **Warm** grain', () => {
    const doc: NoteDocument = {
      blocks: [{ type: 'paragraph', content: [{ text: 'Warm ', bold: true }, { text: 'grain' }] }],
    }
    expect(writeNoteMarkdown(doc)).toBe('**Warm** grain')

    // Also leading/trailing spaces on italic and strike
    const doc2: NoteDocument = {
      blocks: [
        {
          type: 'paragraph',
          content: [{ text: 'Hello' }, { text: ' world ', italic: true }, { text: 'gone ', strike: true }, { text: 'end' }],
        },
      ],
    }
    expect(writeNoteMarkdown(doc2)).toBe('Hello *world* ~~gone~~ end')
  })
})

describe('N4 / N5 / T4: preserved constructs, quiet tidying, and Turn into note', () => {
  it('keeps H4-H6, tables, frontmatter, footnotes, link definitions, and unsupported HTML as rawBlock verbatim', () => {
    const src = [
      '---',
      'title: Pressing',
      '---',
      '',
      '#### Level four heading',
      '',
      '| A | B |',
      '| - | - |',
      '| 1 | 2 |',
      '',
      'Foot[^1]',
      '',
      '[^1]: Footnote body',
      '',
      '[ref]: https://example.com',
      '',
      '<details><summary>More</summary>Body</details>',
      '',
      'Inline <kbd>Cmd</kbd> html',
    ].join('\n')

    const doc = readNoteMarkdown(src)
    expect(doc.blocks.every((b) => b.type === 'rawBlock')).toBe(true)
    expect(writeNoteMarkdown(doc)).toBe(src)
  })

  it('parses HTML comments as htmlComment blocks (Q8)', () => {
    const src = '<!-- remember matte stock -->\n\nBody text'
    const doc = readNoteMarkdown(src)
    expect(doc.blocks[0]!.type).toBe('htmlComment')
    if (doc.blocks[0]!.type === 'htmlComment') {
      expect(doc.blocks[0]!.text).toBe('<!-- remember matte stock -->')
    }
    expect(doc.blocks[1]!.type).toBe('paragraph')
    expect(writeNoteMarkdown(doc)).toBe(src)
  })

  it('parses standalone vault image lines as noteImage and keeps external URLs and inline images raw (Q5)', () => {
    const src = [
      '![Warm sleeve](assets/cover.png)',
      '',
      '![External](https://example.com/photo.jpg)',
      '',
      'Look at ![inline](assets/icon.png) inside a sentence.',
    ].join('\n')

    const doc = readNoteMarkdown(src)
    expect(doc.blocks[0]!.type).toBe('noteImage')
    if (doc.blocks[0]!.type === 'noteImage') {
      expect(doc.blocks[0]!.alt).toBe('Warm sleeve')
      expect(doc.blocks[0]!.src).toBe('assets/cover.png')
    }
    expect(doc.blocks[1]!.type).toBe('rawBlock')
    expect(doc.blocks[2]!.type).toBe('rawBlock')
    expect(writeNoteMarkdown(doc)).toBe(src)
  })

  it('parses web links (http/https) as inline url marks and keeps non-web links raw (Q4)', () => {
    const doc = readNoteMarkdown('See [Discogs](https://discogs.com/release/1) and [local](http://localhost:8080/a)')
    expect(doc.blocks).toHaveLength(1)
    expect(doc.blocks[0]!.type).toBe('paragraph')
    if (doc.blocks[0]!.type === 'paragraph') {
      expect(doc.blocks[0]!.content).toEqual([
        { text: 'See ' },
        { text: 'Discogs', url: 'https://discogs.com/release/1' },
        { text: ' and ' },
        { text: 'local', url: 'http://localhost:8080/a' },
      ])
    }

    const mailto = readNoteMarkdown('Email [me](mailto:test@example.com)')
    expect(mailto.blocks[0]!.type).toBe('rawBlock')
  })

  it('allows ordered lists starting at 0 (Q7) and nested quotes up to depth 6 (Q6)', () => {
    const zeroList = readNoteMarkdown('0. Zero\n1. One')
    expect(zeroList.blocks).toHaveLength(1)
    expect(zeroList.blocks[0]!.type).toBe('orderedList')
    if (zeroList.blocks[0]!.type === 'orderedList') {
      expect(zeroList.blocks[0]!.start).toBe(0)
    }
    const freshZero: NoteDocument = {
      blocks: [
        {
          type: 'orderedList',
          start: 0,
          items: [
            { blocks: [{ type: 'paragraph', content: [{ text: 'Zero' }] }] },
            { blocks: [{ type: 'paragraph', content: [{ text: 'One' }] }] },
          ],
        },
      ],
    }
    expect(writeNoteMarkdown(freshZero)).toBe('0. Zero\n1. One')

    // Depth 6 (5 quotes + paragraph = depth 6) succeeds; depth 7 falls back to rawBlock
    const q5 = readNoteMarkdown('> > > > > Deep quote')
    expect(q5.blocks[0]!.type).toBe('blockquote')
    const q6 = readNoteMarkdown('> > > > > > Too deep')
    expect(q6.blocks[0]!.type).toBe('rawBlock')
  })

  it('writes divider-first as *** (never ---), drops empty checklist items, preserves code fence lang on edit, and omits lang on new code blocks', () => {
    const divFirst: NoteDocument = {
      blocks: [{ type: 'divider' }, { type: 'paragraph', content: [{ text: 'After' }] }],
    }
    expect(writeNoteMarkdown(divFirst)).toBe('***\n\nAfter')

    const emptyTask: NoteDocument = {
      blocks: [
        {
          type: 'taskList',
          items: [
            { checked: false, blocks: [{ type: 'paragraph' }] },
            { checked: true, blocks: [{ type: 'paragraph', content: [{ text: 'Keep me' }] }] },
          ],
        },
      ],
    }
    expect(writeNoteMarkdown(emptyTask)).toBe('- [x] Keep me')

    // Code block preserves language fence when edited
    const origCode = readNoteMarkdown('```ts\nconst a = 1\n```')
    const editedCode = structuredClone(origCode)
    if (editedCode.blocks[0]!.type === 'codeBlock') {
      editedCode.blocks[0]!.text = 'const a = 2'
    }
    expect(writeNoteMarkdown(editedCode, origCode)).toBe('```ts\nconst a = 2\n```')

    // New code block carries no language tag
    const newCode: NoteDocument = { blocks: [{ type: 'codeBlock', text: 'hello()' }] }
    expect(writeNoteMarkdown(newCode)).toBe('```\nhello()\n```')
  })

  it('T4: stripFrameLinks and blocksToNoteDoc strip frame links to plain words with no warning', () => {
    const blocks: BlockNode[] = [
      {
        type: 'paragraph',
        content: [
          { text: 'See ' },
          { text: 'Warm sleeves', link: 'frame-1' },
          { text: ' for the border' },
        ],
      },
    ]
    const stripped = stripFrameLinks(blocks)
    expect(stripped).toEqual([{ type: 'paragraph', content: [{ text: 'See Warm sleeves for the border' }] }])
    // Original blocks untouched
    expect((blocks[0] as Extract<BlockNode, { type: 'paragraph' }>).content![1]!.link).toBe('frame-1')

    const noteDoc = blocksToNoteDoc(blocks, 'sans')
    expect(writeNoteMarkdown(noteDoc)).toBe('See Warm sleeves for the border')
  })
})

describe('Rule 66 / N6 / M3: differential saving, structural edits, CRLF, and oversized guard', () => {
  const realFiles = [
    'README.md',
    'AGENTS.md',
    'docs/agent-canvas-slice-5-plan.md',
    'docs/agent-canvas-spike-1-findings.md',
  ]

  it('produces byte-identical output for untouched real repo Markdown files in both LF and CRLF', () => {
    for (const rel of realFiles) {
      const raw = readFileSync(resolve(process.cwd(), rel), 'utf8')
      const lf = raw.replace(/\r\n/g, '\n')
      const crlf = lf.replace(/\n/g, '\r\n')

      const docLf = readNoteMarkdown(lf)
      expect(writeNoteMarkdown(docLf), `${rel} LF untouched`).toBe(lf)
      expect(writeNoteMarkdown({ blocks: canonicalNoteBlocks(docLf.blocks) }, docLf), `${rel} LF stripped-spans untouched`).toBe(lf)

      const docCrlf = readNoteMarkdown(crlf)
      expect(writeNoteMarkdown(docCrlf), `${rel} CRLF untouched`).toBe(crlf)
      expect(writeNoteMarkdown({ blocks: canonicalNoteBlocks(docCrlf.blocks) }, docCrlf), `${rel} CRLF stripped-spans untouched`).toBe(crlf)
    }
  })

  it('in-place edit of one paragraph, heading, list item, or quote child changes ONLY the lines of that item', () => {
    const src = [
      '---',
      'tags: [vinyl, sleeve]',
      '---',
      '',
      '# Album _Notes_',
      '',
      'First *paragraph* with _custom_ markers.',
      '',
      '* Bullet one with _style_',
      '* Bullet two to edit',
      '* Bullet three untouched',
      '',
      '> First quoted line',
      '>',
      '> Second quoted line',
      '',
      '```js',
      'console.log(1)',
      '```',
      '',
      '| Col | Val |',
      '| --- | --- |',
      '| A   | 1   |',
    ].join('\n')

    const orig = readNoteMarkdown(src)

    // 1. Edit bullet item 2 only
    const editBullet = structuredClone(orig)
    const listBlock = editBullet.blocks.find((b) => b.type === 'bulletList')
    expect(listBlock).toBeDefined()
    if (listBlock?.type === 'bulletList') {
      listBlock.items[1]!.blocks[0] = { type: 'paragraph', content: [{ text: 'Bullet two EDITED' }] }
    }
    const outBullet = writeNoteMarkdown(editBullet, orig)
    expect(diffLineCount(src, outBullet)).toEqual({ removed: 1, added: 1 })
    expect(outBullet).toContain('* Bullet one with _style_')
    expect(outBullet).toContain('* Bullet two EDITED')
    expect(outBullet).toContain('* Bullet three untouched')
    expect(outBullet).toContain('# Album _Notes_')
    expect(outBullet).toContain('| A   | 1   |')

    // 2. Edit quote child 2 only
    const editQuote = structuredClone(orig)
    const quoteBlock = editQuote.blocks.find((b) => b.type === 'blockquote')
    expect(quoteBlock).toBeDefined()
    if (quoteBlock?.type === 'blockquote') {
      quoteBlock.blocks[1] = { type: 'paragraph', content: [{ text: 'Second quoted EDITED' }] }
    }
    const outQuote = writeNoteMarkdown(editQuote, orig)
    expect(diffLineCount(src, outQuote)).toEqual({ removed: 1, added: 1 })
    expect(outQuote).toContain('> First quoted line')
    expect(outQuote).toContain('> Second quoted EDITED')

    // 3. Edit same in CRLF preserves CRLF across every line
    const srcCrlf = src.replace(/\n/g, '\r\n')
    const origCrlf = readNoteMarkdown(srcCrlf)
    const editCrlf = structuredClone(origCrlf)
    const pBlock = editCrlf.blocks.find((b) => b.type === 'paragraph')
    if (pBlock?.type === 'paragraph') {
      pBlock.content = [{ text: 'Updated paragraph' }]
    }
    const outCrlf = writeNoteMarkdown(editCrlf, origCrlf)
    expect(outCrlf.includes('\r\n')).toBe(true)
    expect(outCrlf.replace(/\r\n/g, '').includes('\n')).toBe(false)
    expect(diffLineCount(srcCrlf, outCrlf)).toEqual({ removed: 1, added: 1 })
  })

  it('structural edits (insert, delete, split, merge, reorder) preserve every untouched block verbatim', () => {
    const src = [
      '# Title with _underscores_',
      '',
      '* Bullet with *star* marker',
      '',
      '```ts',
      'const x = 1',
      '```',
      '',
      '| K | V |',
      '| - | - |',
      '| a | b |',
    ].join('\n')

    const orig = readNoteMarkdown(src)
    expect(orig.blocks).toHaveLength(4)
    const [bHeading, bList, bCode, bTable] = orig.blocks as [NoteBlock, NoteBlock, NoteBlock, NoteBlock]

    // Insert
    const inserted = writeNoteMarkdown(
      { blocks: [bHeading, { type: 'paragraph', content: [{ text: 'Brand new' }] }, bList, bCode, bTable] },
      orig,
    )
    expect(inserted).toContain('# Title with _underscores_')
    expect(inserted).toContain('* Bullet with *star* marker')
    expect(inserted).toContain('```ts\nconst x = 1\n```')
    expect(inserted).toContain('| K | V |\n| - | - |\n| a | b |')
    expect(inserted).toContain('Brand new')

    // Delete
    const deleted = writeNoteMarkdown({ blocks: [bHeading, bCode, bTable] }, orig)
    expect(deleted).not.toContain('Bullet')
    expect(deleted).toContain('# Title with _underscores_')
    expect(deleted).toContain('```ts\nconst x = 1\n```')
    expect(deleted).toContain('| K | V |\n| - | - |\n| a | b |')

    // Split (replace heading with two paragraphs while keeping other blocks verbatim)
    const split = writeNoteMarkdown(
      {
        blocks: [
          { type: 'paragraph', content: [{ text: 'Part A' }] },
          { type: 'paragraph', content: [{ text: 'Part B' }] },
          bList,
          bCode,
          bTable,
        ],
      },
      orig,
    )
    expect(split).toContain('Part A\n\nPart B')
    expect(split).toContain('* Bullet with *star* marker')
    expect(split).toContain('```ts\nconst x = 1\n```')

    // Merge (combine first two into one paragraph while keeping code & table verbatim)
    const merged = writeNoteMarkdown(
      { blocks: [{ type: 'paragraph', content: [{ text: 'Combined heading and bullet' }] }, bCode, bTable] },
      orig,
    )
    expect(merged).toContain('Combined heading and bullet')
    expect(merged).toContain('```ts\nconst x = 1\n```')
    expect(merged).toContain('| K | V |\n| - | - |\n| a | b |')

    // Reorder (swap table and heading, even with stripped spans!)
    const reordered = writeNoteMarkdown(
      { blocks: canonicalNoteBlocks([bTable, bCode, bList, bHeading]) },
      orig,
    )
    expect(reordered.indexOf('| K | V |')).toBeLessThan(reordered.indexOf('```ts'))
    expect(reordered.indexOf('```ts')).toBeLessThan(reordered.indexOf('* Bullet with *star* marker'))
    expect(reordered.indexOf('* Bullet with *star* marker')).toBeLessThan(reordered.indexOf('# Title with _underscores_'))
  })

  it('oversized files (> 256 KB) open as a single rawBlock without hanging and preserve every byte on save', () => {
    // Unescaped brackets are the pathological CommonMark case Spike 1 identified
    const big = '[a'.repeat(Math.ceil((MAX_NOTE_BYTES + 1024) / 2))
    expect(big.length).toBeGreaterThan(MAX_NOTE_BYTES)
    const start = performance.now()
    const doc = readNoteMarkdown(big)
    const elapsed = performance.now() - start
    expect(elapsed).toBeLessThan(500)
    expect(doc.oversized).toBe(true)
    expect(doc.blocks).toHaveLength(1)
    expect(doc.blocks[0]!.type).toBe('rawBlock')
    expect(writeNoteMarkdown(doc)).toBe(big)
  })
})

describe('M2: 200-seed round-trip property sweep', () => {
  const FONTS: readonly FontId[] = ['sans', 'serif', 'mono', 'hand', 'display']
  const WORDS = ['alpha', 'beta', 'grain', 'sleeve', '2026', 'cover', 'track', 'note', 'warm', 'matte', 'a_b', '100%']

  function randomRuns(rng: ReturnType<typeof createRng>, inHeading: boolean): NoteInline[] {
    const count = rng.int(1, 5)
    const out: NoteInline[] = []
    for (let i = 0; i < count; i++) {
      if (i > 0) {
        if (!inHeading && rng.chance(0.15)) out.push({ type: 'hardBreak' })
        else out.push({ text: ' ' })
      }
      const word = rng.pick(WORDS)
      const run: NoteRun = { text: word }
      if (!inHeading && rng.chance(0.25)) run.bold = true
      if (rng.chance(0.25)) run.italic = true
      if (rng.chance(0.2)) run.underline = true
      if (rng.chance(0.2)) run.strike = true
      if (rng.chance(0.15)) run.code = true
      if (rng.chance(0.15)) run.font = rng.pick(FONTS)
      if (rng.chance(0.15) && !run.code) run.url = `https://example.com/${word}`
      out.push(run)
    }
    return out
  }

  function randomBlock(rng: ReturnType<typeof createRng>, depth: number): NoteBlock {
    const kind = depth >= 4 ? rng.int(0, 3) : rng.int(0, 7)
    switch (kind) {
      case 0:
        return { type: 'paragraph', content: randomRuns(rng, false) }
      case 1:
        return { type: 'heading', level: (rng.int(1, 3) as 1 | 2 | 3), content: randomRuns(rng, true) }
      case 2:
        return { type: 'codeBlock', text: `const v = ${rng.int(0, 99)}\nreturn v` }
      case 3:
        return { type: 'divider' }
      case 4:
        return {
          type: 'bulletList',
          items: Array.from({ length: rng.int(1, 3) }, () => ({
            blocks: [{ type: 'paragraph', content: randomRuns(rng, false) }],
          })),
        }
      case 5:
        return {
          type: 'orderedList',
          ...(rng.chance(0.3) ? { start: rng.pick([0, 3, 7]) } : {}),
          items: Array.from({ length: rng.int(1, 3) }, () => ({
            blocks: [{ type: 'paragraph', content: randomRuns(rng, false) }],
          })),
        }
      case 6:
        return {
          type: 'taskList',
          items: Array.from({ length: rng.int(1, 3) }, () => ({
            checked: rng.chance(0.5),
            blocks: [{ type: 'paragraph', content: randomRuns(rng, false) }],
          })),
        }
      default:
        return {
          type: 'blockquote',
          blocks: Array.from({ length: rng.int(1, 2) }, () => randomBlock(rng, depth + 1)),
        }
    }
  }

  it('round-trips 200 seeded random note documents through write -> read identically', () => {
    const rng = createRng(5303)
    for (let seed = 0; seed < 200; seed++) {
      const blocks = Array.from({ length: rng.int(1, 6) }, () => randomBlock(rng, 1))
      const doc: NoteDocument = { blocks }
      const md = writeNoteMarkdown(doc)
      const reread = readNoteMarkdown(md)
      expect(canonicalNoteBlocks(reread.blocks), `seed=${seed}\n${md}`).toEqual(canonicalNoteBlocks(blocks))
      // Second write must be byte-identical to first write (idempotent)
      expect(writeNoteMarkdown(reread), `seed=${seed} idempotent`).toBe(md)
    }
  })
})
