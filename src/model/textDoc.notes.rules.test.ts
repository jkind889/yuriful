import { describe, expect, it } from 'vitest'
import { normalizeNotePath } from '../../server/notes.ts'
import { readBoardFile, writeBoardFile } from './boardFile.ts'
import { DEFAULT_VIEWPORT, isLoadableDoc, parseDoc, serializeDoc } from './doc.ts'
import { blocksToNoteDoc, noteDocToBlocks, readNoteMarkdown, writeNoteMarkdown } from './notes/index.ts'
import { applyOps, applyOpsChecked, diffBoards, invertOps } from './ops.ts'
import type { BoardState } from './ops.ts'
import { compactOps, expandOps } from './opsCompact.ts'
import { canonicalTextContent, isBlankTextDoc, isValidNoteFile, keepLinks, linkTargets, needsRichFence, parseBlocks, plainTextOf } from './textDoc.ts'
import { DOC_VERSION, isHardBreakInline } from './types.ts'
import type { BlockNode, BoardDoc, InlineNode, TextRecord } from './types.ts'

const textRec = (overrides: Partial<TextRecord> = {}): TextRecord => ({
  id: 't1',
  type: 'text',
  left: 10,
  top: 20,
  angle: 0,
  text: 'hello',
  fontSize: 16,
  width: 240,
  ...overrides,
})

const boardOf = (objects: BoardDoc['objects'], frames: BoardDoc['frames'] = []): BoardDoc => ({
  version: DOC_VERSION,
  title: 'Notes board',
  frames,
  objects,
  viewport: { ...DEFAULT_VIEWPORT },
})

const stateOf = (doc: BoardDoc): BoardState => ({
  title: doc.title,
  frames: doc.frames,
  objects: doc.objects,
})

describe('Step 5b model extensions (N9, Spike 1 Q1–Q8)', () => {
  it('validates and preserves InlineRun.url while keeping it mutually exclusive with frame link', () => {
    const blocks: BlockNode[] = [
      {
        type: 'paragraph',
        content: [
          { text: 'Visit ' },
          { text: 'Example', url: 'https://example.com/a?x=1&y=2', bold: true },
          { text: ' or ' },
          { text: 'HTTP', url: 'http://example.org/path' },
        ],
      },
    ]
    const parsed = parseBlocks(blocks)
    expect(parsed).toStrictEqual(blocks)
    // Stays in rich `blocks` form (cannot collapse to compact spans).
    const content = canonicalTextContent({ text: '', blocks })
    expect(content?.blocks).toStrictEqual(blocks)
    expect(content?.text).toBe('Visit Example or HTTP')

    // Invalid URLs are stripped leniently.
    for (const bad of ['javascript:alert(1)', 'ftp://example.com', 'not-a-url', 'https://bad url.com', 'https://a<b', 'https://a\u0007b', '']) {
      const cleaned = parseBlocks([{ type: 'paragraph', content: [{ text: 'x', url: bad }] }])
      expect(cleaned, bad).toStrictEqual([{ type: 'paragraph', content: [{ text: 'x' }] }])
    }

    // Mutually exclusive with frame link: both valid on the same run is rejected.
    expect(
      parseBlocks([{ type: 'paragraph', content: [{ text: 'conflict', link: 'frame-1', url: 'https://example.com' }] }]),
    ).toBeNull()

    // keepLinks drops dangling frame links without touching web urls.
    const mixed: BlockNode[] = [
      {
        type: 'paragraph',
        content: [
          { text: 'frame ', link: 'gone' },
          { text: 'web', url: 'https://example.com' },
        ],
      },
    ]
    expect(linkTargets({ blocks: mixed })).toEqual(['gone'])
    const kept = keepLinks({ text: 'frame web', blocks: mixed }, () => false)
    expect(kept.blocks).toStrictEqual([
      {
        type: 'paragraph',
        content: [
          { text: 'frame ' },
          { text: 'web', url: 'https://example.com' },
        ],
      },
    ])
  })

  it('supports hardBreak inside paragraphs (including lists and quotes), rejects hardBreak in headings', () => {
    const content: InlineNode[] = [{ text: 'Line 1' }, { type: 'hardBreak' }, { text: 'Line 2', italic: true }]
    expect(isHardBreakInline(content[1]!)).toBe(true)
    expect(isHardBreakInline(content[0]!)).toBe(false)

    const blocks: BlockNode[] = [
      { type: 'paragraph', content },
      { type: 'bulletList', items: [{ blocks: [{ type: 'paragraph', content: [{ text: 'a' }, { type: 'hardBreak' }, { text: 'b' }] }] }] },
      { type: 'blockquote', blocks: [{ type: 'paragraph', content: [{ text: 'q1' }, { type: 'hardBreak' }, { text: 'q2' }] }] },
    ]
    const parsed = parseBlocks(blocks)
    expect(parsed).toStrictEqual(blocks)
    expect(plainTextOf(parsed!)).toBe('Line 1\nLine 2\na\nb\nq1\nq2')

    // Runs on either side of a hardBreak must not merge across the break.
    const split = parseBlocks([{ type: 'paragraph', content: [{ text: 'a' }, { type: 'hardBreak' }, { text: 'b' }] }])
    expect(split).toStrictEqual([{ type: 'paragraph', content: [{ text: 'a' }, { type: 'hardBreak' }, { text: 'b' }] }])

    // hardBreak is NOT allowed inside a heading.
    expect(
      parseBlocks([{ type: 'heading', level: 1, content: [{ text: 'A' }, { type: 'hardBreak' } as never, { text: 'B' }] }]),
    ).toBeNull()
  })

  it('supports rawBlock, htmlComment, noteImage (vault-relative only), and orderedList.start === 0', () => {
    const blocks: BlockNode[] = [
      { type: 'rawBlock', text: '| A | B |\n| - | - |\n| 1 | 2 |' },
      { type: 'htmlComment', text: '<!-- keep dimmed -->' },
      { type: 'noteImage', raw: '![Sleeve](assets/cover.png)', alt: 'Sleeve', src: 'assets/cover.png' },
      { type: 'noteImage', raw: '![Inner](../assets/inner.jpg)', alt: 'Inner', src: '../assets/inner.jpg' },
      { type: 'orderedList', start: 0, items: [{ blocks: [{ type: 'paragraph', content: [{ text: 'zero' }] }] }] },
    ]
    const parsed = parseBlocks(blocks)
    expect(parsed).toStrictEqual(blocks)

    // orderedList start: 1 is still omitted; negative/invalid starts are omitted.
    const one = parseBlocks([{ type: 'orderedList', start: 1, items: [{ blocks: [{ type: 'paragraph' }] }] }])
    expect(one).toStrictEqual([{ type: 'orderedList', items: [{ blocks: [{ type: 'paragraph' }] }] }])
    const neg = parseBlocks([{ type: 'orderedList', start: -1, items: [{ blocks: [{ type: 'paragraph' }] }] }])
    expect(neg).toStrictEqual([{ type: 'orderedList', items: [{ blocks: [{ type: 'paragraph' }] }] }])

    // noteImage rejects external URLs, absolute paths, backslashes, control chars, empty src.
    for (const badSrc of ['https://example.com/a.png', 'http://x.test/a.png', 'data:image/png;base64,AA', '/abs/a.png', '\\win\\a.png', '', 'a\u0000b.png']) {
      expect(
        parseBlocks([{ type: 'noteImage', raw: `![a](${badSrc})`, alt: 'a', src: badSrc }]),
        badSrc,
      ).toBeNull()
    }
  })

  it('computes plainTextOf and isBlankTextDoc for new block/inline kinds', () => {
    expect(plainTextOf([{ type: 'rawBlock', text: '#### Sub' }])).toBe('#### Sub')
    expect(plainTextOf([{ type: 'htmlComment', text: '<!-- hi -->' }])).toBe('<!-- hi -->')
    expect(plainTextOf([{ type: 'noteImage', raw: '![Sleeve](assets/a.png)', alt: 'Sleeve', src: 'assets/a.png' }])).toBe('Sleeve')
    expect(plainTextOf([{ type: 'noteImage', raw: '![](assets/a.png)', alt: '', src: 'assets/a.png' }])).toBe('![](assets/a.png)')

    // Cards holding rawBlock, htmlComment, or noteImage are NEVER blank (even with empty text).
    expect(isBlankTextDoc({ text: '', blocks: [{ type: 'rawBlock', text: '' }] })).toBe(false)
    expect(isBlankTextDoc({ text: '', blocks: [{ type: 'htmlComment', text: '' }] })).toBe(false)
    expect(isBlankTextDoc({ text: '', blocks: [{ type: 'noteImage', raw: '![](a.png)', alt: '', src: 'a.png' }] })).toBe(false)
    expect(isBlankTextDoc({ text: '\n', blocks: [{ type: 'paragraph', content: [{ type: 'hardBreak' }] }] })).toBe(true)
  })

  it('validates TextRecord.noteFile strictly in parseDoc and serializes it right after captionOf in boardFile', () => {
    for (const ok of ['Pressing notes.md', 'albums/Sleeve notes.md', 'a/b/c.md', '日本語のメモ.md']) {
      expect(isValidNoteFile(ok), ok).toBe(true)
      const doc = boardOf([textRec({ noteFile: ok })])
      const loaded = parseDoc(serializeDoc(doc))
      expect(loaded, ok).not.toBeNull()
      expect((loaded!.objects[0] as TextRecord).noteFile).toBe(ok)
    }

    for (const bad of [
      '',
      '.md',
      'notes.txt',
      'Pressing notes',
      '/Pressing notes.md',
      'albums//a.md',
      '../escape.md',
      'albums/../escape.md',
      'albums/./a.md',
      '.hidden.md',
      'albums/.hidden.md',
      '.git/note.md',
      'albums\\note.md',
      'C:note.md',
      'bad\u0007.md',
      'bad\n.md',
      'dir/',
    ]) {
      expect(isValidNoteFile(bad), bad).toBe(false)
      const raw = { ...boardOf([textRec()]), version: 3, objects: [{ ...textRec(), noteFile: bad }] }
      expect(parseDoc(raw), bad).toBeNull()
      expect(isLoadableDoc(raw), bad).toBe(false)
    }

    // boardFile serializes `noteFile` directly after `captionOf` (and before `left`).
    const img = { id: 'img1', type: 'image' as const, left: 0, top: 0, angle: 0, assetId: 'a1', scaleX: 1, scaleY: 1 }
    const note = textRec({ id: 'n1', noteFile: 'Pressing notes.md', captionOf: 'img1', text: 'Test pressing' })
    const fileText = writeBoardFile(stateOf(boardOf([img, note])), { id: 'b1', savedBy: 'dev' })!
    expect(fileText).not.toBeNull()
    const noteLine = fileText.split('\n').find((l) => l.includes('"id":"n1"'))!
    const captionIdx = noteLine.indexOf('"captionOf"')
    const noteFileIdx = noteLine.indexOf('"noteFile"')
    const leftIdx = noteLine.indexOf('"left"')
    expect(captionIdx).toBeGreaterThan(-1)
    expect(noteFileIdx).toBeGreaterThan(captionIdx)
    expect(leftIdx).toBeGreaterThan(noteFileIdx)

    const readBack = readBoardFile(fileText)
    expect(readBack.ok).toBe(true)
    if (readBack.ok) {
      expect((readBack.board.objects[1] as TextRecord).noteFile).toBe('Pressing notes.md')
    }
  })

  it('triggers needsRichFence for all new constructs and noteFile, while keeping plain boards at v1', () => {
    const plain = boardOf([textRec({ text: 'plain' })])
    expect(needsRichFence(plain)).toBe(false)
    expect(serializeDoc(plain).version).toBe(1)

    const cases: Array<[string, TextRecord]> = [
      ['noteFile', textRec({ noteFile: 'Note.md' })],
      ['hardBreak', textRec({ text: 'a\nb', blocks: [{ type: 'paragraph', content: [{ text: 'a' }, { type: 'hardBreak' }, { text: 'b' }] }] })],
      ['url', textRec({ text: 'site', blocks: [{ type: 'paragraph', content: [{ text: 'site', url: 'https://example.com' }] }] })],
      ['rawBlock', textRec({ text: '#### h4', blocks: [{ type: 'rawBlock', text: '#### h4' }] })],
      ['htmlComment', textRec({ text: '<!-- c -->', blocks: [{ type: 'htmlComment', text: '<!-- c -->' }] })],
      ['noteImage', textRec({ text: 'Sleeve', blocks: [{ type: 'noteImage', raw: '![Sleeve](a.png)', alt: 'Sleeve', src: 'a.png' }] })],
      ['orderedList start 0', textRec({ text: 'zero', blocks: [{ type: 'orderedList', start: 0, items: [{ blocks: [{ type: 'paragraph', content: [{ text: 'zero' }] }] }] }] })],
    ]
    for (const [label, rec] of cases) {
      const stored = serializeDoc(boardOf([rec]))
      expect(needsRichFence({ objects: stored.objects }), label).toBe(true)
      expect(stored.version, label).toBe(3)
      const reloaded = parseDoc(stored)
      expect(reloaded, label).not.toBeNull()
      expect(reloaded!.objects[0]).toStrictEqual(rec)
    }
  })

  it('round-trips note cards and new blocks cleanly through ops and opsCompact', () => {
    const before = stateOf(boardOf([textRec({ id: 't1', text: 'Draft' })]))
    const afterBlocks: BlockNode[] = [
      { type: 'paragraph', content: [{ text: 'Line 1' }, { type: 'hardBreak' }, { text: 'Link', url: 'https://example.com' }] },
      { type: 'rawBlock', text: '| a | b |\n| - | - |' },
      { type: 'htmlComment', text: '<!-- todo -->' },
      { type: 'noteImage', raw: '![Cover](assets/cover.png)', alt: 'Cover', src: 'assets/cover.png' },
      { type: 'orderedList', start: 0, items: [{ blocks: [{ type: 'paragraph', content: [{ text: 'zero' }] }] }] },
    ]
    const after = stateOf(
      boardOf([
        textRec({
          id: 't1',
          noteFile: 'Pressing notes.md',
          text: plainTextOf(afterBlocks),
          blocks: afterBlocks,
        }),
      ]),
    )
    const ops = diffBoards(before, after)
    const checked = applyOpsChecked(before, ops)
    expect(checked.ok).toBe(true)
    if (checked.ok) expect(checked.board).toStrictEqual(after)

    const back = applyOps(after, invertOps(ops))
    expect(back).toStrictEqual(before)

    const compacted = compactOps(ops)
    const expanded = expandOps(compacted, before)
    expect(applyOps(before, expanded)).toStrictEqual(after)

    // Invalid noteFile via ops is refused by applyOpsChecked.
    const badOps = diffBoards(before, stateOf(boardOf([textRec({ id: 't1', noteFile: '../bad.md' })])))
    expect(applyOpsChecked(before, badOps).ok).toBe(false)
  })
})

describe('NoteDocument <-> BlockNode[] bridge (N9, T4)', () => {
  it('round-trips every new block and inline kind losslessly between NoteDocument and BlockNode[]', () => {
    const md = [
      'Line one',
      '[Example](https://example.com) and **bold**',
      '',
      '#### Raw H4',
      '',
      '<!-- dimmed comment -->',
      '',
      '![Sleeve](assets/cover.png)',
      '',
      '0. Zero item',
      '1. First item',
    ].join('\n')

    const noteDoc = readNoteMarkdown(md)
    const blocks = noteDocToBlocks(noteDoc)
    expect(parseBlocks(blocks)).toStrictEqual(blocks)
    expect(blocks).toStrictEqual([
      {
        type: 'paragraph',
        content: [
          { text: 'Line one' },
          { type: 'hardBreak' },
          { text: 'Example', url: 'https://example.com' },
          { text: ' and ' },
          { text: 'bold', bold: true },
        ],
      },
      { type: 'rawBlock', text: '#### Raw H4' },
      { type: 'htmlComment', text: '<!-- dimmed comment -->' },
      { type: 'noteImage', raw: '![Sleeve](assets/cover.png)', alt: 'Sleeve', src: 'assets/cover.png' },
      {
        type: 'orderedList',
        start: 0,
        items: [
          { blocks: [{ type: 'paragraph', content: [{ text: 'Zero item' }] }] },
          { blocks: [{ type: 'paragraph', content: [{ text: 'First item' }] }] },
        ],
      },
    ])

    // Round-trip back to NoteDocument and Markdown.
    const roundTrippedDoc = blocksToNoteDoc(blocks)
    const written = writeNoteMarkdown(roundTrippedDoc)
    expect(noteDocToBlocks(readNoteMarkdown(written))).toStrictEqual(blocks)
  })

  it('strips frame links per T4 while preserving web urls and hardBreaks in blocksToNoteDoc', () => {
    const blocks: BlockNode[] = [
      {
        type: 'paragraph',
        content: [
          { text: 'See ' },
          { text: 'Warm sleeves', link: 'frame-1' },
          { type: 'hardBreak' },
          { text: 'Reference', url: 'https://example.com/ref' },
        ],
      },
    ]
    const noteDoc = blocksToNoteDoc(blocks)
    const md = writeNoteMarkdown(noteDoc)
    expect(md).toBe('See Warm sleeves\n[Reference](https://example.com/ref)')
  })

  it('maps an empty NoteDocument to a valid single empty paragraph and writes back empty', () => {
    const blocks = noteDocToBlocks(readNoteMarkdown(''))
    expect(blocks).toStrictEqual([{ type: 'paragraph' }])
    expect(parseBlocks(blocks)).toStrictEqual([{ type: 'paragraph' }])
    expect(writeNoteMarkdown(blocksToNoteDoc(blocks))).toBe('')
  })

  it('aligns isValidNoteFile with server normalizeNotePath (case-insensitive .md, forbidden chars, trailing dot/space, Windows reserved names)', () => {
    const valid = [
      'Pressing notes.md',
      'sub/Sketch.MD',
      'Notes.Md',
      'a/b/c.mD',
      'console.md',
      'com0.md',
    ]
    const invalid = [
      'bad<name>.md',
      'bad:name.md',
      'bad"name.md',
      'bad|name.md',
      'bad?name.md',
      'bad*name.md',
      'dir /note.md',
      'dir./note.md',
      'note .md',
      'note..md',
      'CON.md',
      'prn.MD',
      'sub/aux.md',
      'NUL.md',
      'com1.md',
      'COM9.md',
      'lpt1.md',
      'LPT9.MD',
      'con/note.md',
      'aux.extra.md',
    ]
    for (const p of valid) {
      expect(isValidNoteFile(p), `valid: ${p}`).toBe(true)
      expect(normalizeNotePath(p).ok, `server valid: ${p}`).toBe(true)
    }
    for (const p of invalid) {
      expect(isValidNoteFile(p), `invalid: ${p}`).toBe(false)
      expect(normalizeNotePath(p).ok, `server invalid: ${p}`).toBe(false)
    }
  })
})
