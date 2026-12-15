import { describe, expect, it } from 'vitest'
import { DEFAULT_VIEWPORT } from '../doc.ts'
import { DOC_VERSION } from '../types.ts'
import type { BlockNode, BoardDoc, FrameRecord, TextRecord } from '../types.ts'
import { blocksToMarkdown, inlineMarkdown } from './blocksToMarkdown.ts'
import { boardToMarkdown } from './boardToMarkdown.ts'
import { findIn } from './find.ts'
import { outlineOf, partOf } from './readingViews.ts'

const noImages = new Map<string, string | null>()
const asGiven = (ids: readonly string[]) => [...ids]

const textCard = (id: string, text: string, extra: Partial<TextRecord> = {}): TextRecord => ({
  id,
  type: 'text',
  left: 0,
  top: 0,
  angle: 0,
  text,
  fontSize: 16,
  width: 240,
  ...extra,
})

const frameRec = (id: string, name: string): FrameRecord => ({
  id,
  name,
  left: 0,
  top: 0,
  width: 400,
  height: 300,
})

const boardDoc = (objects: BoardDoc['objects'], frames: FrameRecord[] = []): BoardDoc => ({
  version: DOC_VERSION,
  title: 'Sleeve Direction',
  frames,
  objects,
  viewport: { ...DEFAULT_VIEWPORT },
})

describe('blocksToMarkdown extensions (N9, N11)', () => {
  it('writes hardBreak as a plain newline inside a paragraph and escapes line-start markers after it', () => {
    const blocks: BlockNode[] = [
      {
        type: 'paragraph',
        content: [
          { text: 'First line' },
          { type: 'hardBreak' },
          { text: 'Second line' },
          { type: 'hardBreak' },
          { text: '- not a bullet' },
        ],
      },
    ]
    expect(blocksToMarkdown(blocks, { headingShift: 2 })).toStrictEqual({
      lines: ['First line', 'Second line', '\\- not a bullet'],
      endsInListOrQuote: false,
    })
  })

  it('writes web urls as [words](url), distinct from frame links', () => {
    expect(
      inlineMarkdown([
        { text: 'Docs', url: 'https://example.com/guide', bold: true },
        { text: ' and ' },
        { text: 'Frame', link: 'f1' },
      ]),
    ).toBe('[**Docs**](https://example.com/guide) and [Frame](#^f1)')

    expect(inlineMarkdown([{ text: 'Spaced', url: 'https://example.com/a_(b)' }])).toBe('[Spaced](<https://example.com/a_(b)>)')
  })

  it('writes rawBlock, htmlComment, noteImage, and orderedList starting at 0 verbatim', () => {
    const blocks: BlockNode[] = [
      { type: 'rawBlock', text: '| A | B |\n| - | - |' },
      { type: 'htmlComment', text: '<!-- dimmed note -->' },
      { type: 'noteImage', raw: '![Sleeve](assets/cover.png)', alt: 'Sleeve', src: 'assets/cover.png' },
      {
        type: 'orderedList',
        start: 0,
        items: [
          { blocks: [{ type: 'paragraph', content: [{ text: 'Zero' }] }] },
          { blocks: [{ type: 'paragraph', content: [{ text: 'One' }] }] },
        ],
      },
    ]
    expect(blocksToMarkdown(blocks, { headingShift: 2 })).toStrictEqual({
      lines: [
        '| A | B |',
        '| - | - |',
        '',
        '<!-- dimmed note -->',
        '',
        '![Sleeve](assets/cover.png)',
        '',
        '0. Zero',
        '1. One',
      ],
      endsInListOrQuote: true,
    })
  })
})

describe('T11 board reading form and live note reads (N11)', () => {
  it('writes one-line Note reference in boards/<name>.md when noteContents is omitted', () => {
    const f1 = frameRec('f1', 'Pressing')
    const noteCard = textCard('n1', 'Test pressing due 14 March\nSecond paragraph should NOT appear in reading file', {
      code: 'N2',
      frameId: 'f1',
      noteFile: 'Pressing notes.md',
    })
    const emptyNote = textCard('n2', '', { frameId: 'f1', noteFile: 'Empty.md' })
    const quotedFirstLine = textCard('n3', 'Tour "26" \\ draft', { frameId: 'f1', noteFile: 'sub/Tour.md' })

    const doc = boardDoc([noteCard, emptyNote, quotedFirstLine], [f1])
    const md = boardToMarkdown(doc, { file: 'sleeve.board.jsonl', imageFiles: noImages, order: asGiven })

    expect(md).toContain('Note: notes/Pressing notes.md, "Test pressing due 14 March"\n[N2] ^n1')
    expect(md).not.toContain('Second paragraph should NOT appear')
    expect(md).toContain('Note: notes/Empty.md\n^n2')
    expect(md).toContain('Note: notes/sub/Tour.md, "Tour \\"26\\" \\\\ draft"\n^n3')

    // partOf stays 100% verbatim inside boardToMarkdown.
    const part = partOf(doc, 'n1', { file: 'sleeve.board.jsonl', imageFiles: noImages, order: asGiven })
    expect(part.found).toBe(true)
    if (part.found) {
      expect(part.markdown).toBe('Note: notes/Pressing notes.md, "Test pressing due 14 March"\n[N2] ^n1\n')
      expect(md).toContain(part.markdown.trimEnd())
    }

    // outlineOf counts note cards as texts.
    expect(outlineOf(doc, { order: asGiven })).toContain('0 images, 3 texts')
  })

  it('inlines fresh note content when noteContents is supplied and falls back when file is missing', () => {
    const present = textCard('n1', 'Stale cached text', { code: 'K4', noteFile: 'Pressing notes.md' })
    const missing = textCard('n2', 'Last known words on disk', { noteFile: 'Missing.md' })
    const emptyLive = textCard('n3', 'Old text', { noteFile: 'Blank.md' })
    const doc = boardDoc([present, missing, emptyLive])

    const noteContents = new Map<string, string>([
      ['Pressing notes.md', '# Pressing schedule\n\nTest pressing moved to 20 March.\n'],
      ['Blank.md', '   \n'],
    ])

    const md = boardToMarkdown(doc, { file: 'sleeve.board.jsonl', imageFiles: noImages, order: asGiven, noteContents })
    expect(md).toContain('Note: notes/Pressing notes.md\n\n# Pressing schedule\n\nTest pressing moved to 20 March.\n[K4] ^n1')
    expect(md).not.toContain('Stale cached text')

    // Missing note falls back to last known text from card.
    expect(md).toContain('Note: notes/Missing.md\n\nLast known words on disk\n^n2')

    // Empty live note writes header + anchor cleanly without extra blank line.
    expect(md).toContain('Note: notes/Blank.md\n^n3')

    // partOf with noteContents matches boardToMarkdown verbatim.
    const part = partOf(doc, 'K4', { file: 'sleeve.board.jsonl', imageFiles: noImages, order: asGiven, noteContents })
    expect(part.found).toBe(true)
    if (part.found) {
      expect(part.markdown).toBe('Note: notes/Pressing notes.md\n\n# Pressing schedule\n\nTest pressing moved to 20 March.\n[K4] ^n1\n')
      expect(md).toContain(part.markdown.trimEnd())
    }
  })

  it('searches fresh note content in findIn and falls back to stored text when noteContents omits the file', () => {
    const f1 = frameRec('f1', 'Production')
    const liveNote = textCard('n1', 'Stale zebra text', { code: 'N1', frameId: 'f1', noteFile: 'Pressing notes.md' })
    const missingNote = textCard('n2', 'Fallback cobalt text', { frameId: 'f1', noteFile: 'Gone.md' })
    const doc = boardDoc([liveNote, missingNote], [f1])

    const noteContents = new Map<string, string>([
      ['Pressing notes.md', '## Pressing\n\n**Warm grain** arrives Friday'],
    ])

    const board = { file: 'sleeve.board.jsonl', id: 'b1', changed: 1000, doc, imageFiles: noImages, noteContents }

    // Finds words in fresh disk content (with Markdown markers stripped).
    const freshHit = findIn([board], 'Warm grain', { orderOf: () => asGiven })
    expect(freshHit.hits).toStrictEqual([
      {
        file: 'sleeve.board.jsonl',
        title: 'Sleeve Direction',
        frame: 'Production',
        id: 'n1',
        code: 'N1',
        kind: 'text',
        line: 'Warm grain arrives Friday',
      },
    ])

    // Does not match stale text replaced on disk.
    expect(findIn([board], 'zebra', { orderOf: () => asGiven }).hits).toHaveLength(0)

    // Falls back to card's stored text when noteContents does not have the file.
    const fallbackHit = findIn([board], 'cobalt', { orderOf: () => asGiven })
    expect(fallbackHit.hits).toHaveLength(1)
    expect(fallbackHit.hits[0]!.id).toBe('n2')
    expect(fallbackHit.hits[0]!.line).toBe('Fallback cobalt text')
  })
})
