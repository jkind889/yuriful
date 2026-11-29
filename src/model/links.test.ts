import { describe, expect, it } from 'vitest'
import { createEmptyDoc, parseDoc, sceneEqual, serializeDoc } from './doc.ts'
import { canonicalTextFormatting } from './richText.ts'
import { blocksToLegacy, canonicalTextContent, keepLinks, legacyToBlocks, linkTargets, parseBlocks } from './textDoc.ts'
import type { BlockNode, BoardDoc, TextRecord } from './types.ts'

/** Links in the stored form (rules L1 to L3) and the one function that drops links to frames that are not there (L3, L10, L12). */

const text = (patch: Partial<TextRecord> = {}): TextRecord => ({ type: 'text', id: 't', left: 0, top: 0, angle: 0, text: 'Contents', fontSize: 20, width: 300, ...patch })
const board = (objects: TextRecord[], frames = [{ id: 'F1', name: 'LOONA', left: 0, top: 0, width: 100, height: 100 }]): BoardDoc => ({ ...createEmptyDoc(), frames, objects })

describe('the stored form of a link (L1, L2)', () => {
  it('is a value on spans beside the font, merged only with an equal link, and keeps a text compact', () => {
    const fmt = canonicalTextFormatting('Butterfly Satellite', {
      spans: [{ start: 0, end: 4, link: 'F1' }, { start: 4, end: 9, link: 'F1', bold: true }, { start: 10, end: 19, link: 'F2' }],
    })
    expect(fmt.spans).toEqual([{ start: 0, end: 4, link: 'F1' }, { start: 4, end: 9, bold: true, link: 'F1' }, { start: 10, end: 19, link: 'F2' }])
    const merged = canonicalTextFormatting('ab', { spans: [{ start: 0, end: 1, link: 'F1' }, { start: 1, end: 2, link: 'F1' }] })
    expect(merged.spans).toEqual([{ start: 0, end: 2, link: 'F1' }])
    // A link alone never needs blocks: the compact form round-trips.
    const content = canonicalTextContent({ text: '', blocks: [{ type: 'paragraph', content: [{ text: '리뷰 ' }, { text: 'track-by-track notes', link: 'F1' }] }] })
    expect(content).toEqual({ text: '리뷰 track-by-track notes', spans: [{ start: 3, end: 23, link: 'F1' }] })
    expect(legacyToBlocks(content!.text, content!)).toEqual([{ type: 'paragraph', content: [{ text: '리뷰 ' }, { text: 'track-by-track notes', link: 'F1' }] }])
    expect(blocksToLegacy(legacyToBlocks(content!.text, content!))).toEqual(content)
  })

  it('carries a link across a line break only when both lines share it, like a font', () => {
    expect(canonicalTextFormatting('ab\ncd', { spans: [{ start: 0, end: 5, link: 'F1' }] }).spans).toEqual([{ start: 0, end: 5, link: 'F1' }])
    expect(canonicalTextFormatting('ab\ncd', { spans: [{ start: 0, end: 2, link: 'F1' }, { start: 3, end: 5, link: 'F2' }] }).spans).toEqual([{ start: 0, end: 2, link: 'F1' }, { start: 3, end: 5, link: 'F2' }])
  })

  it('is on runs of blocks beside the font; neighbouring runs merge only when the link is equal too', () => {
    const blocks = parseBlocks([{ type: 'bulletList', items: [{ blocks: [{ type: 'paragraph', content: [{ text: 'a', link: 'F1' }, { text: 'b', link: 'F1' }, { text: 'c', link: 'F2', font: 'serif' }, { text: 'd' }] }] }] }])
    expect(blocks).toEqual([{ type: 'bulletList', items: [{ blocks: [{ type: 'paragraph', content: [{ text: 'ab', link: 'F1' }, { text: 'c', font: 'serif', link: 'F2' }, { text: 'd' }] }] }] }])
    expect(parseBlocks([{ type: 'codeBlock', text: 'x', link: 'F1' }])).toEqual([{ type: 'codeBlock', text: 'x' }])
  })

  it('drops a malformed link, never fatally', () => {
    for (const link of ['', 7, null, true, 'x'.repeat(65), {}]) {
      expect(canonicalTextFormatting('ab', { spans: [{ start: 0, end: 2, link }] }).spans).toBeUndefined()
      expect(parseBlocks([{ type: 'paragraph', content: [{ text: 'ab', link }] }])).toEqual([{ type: 'paragraph', content: [{ text: 'ab' }] }])
    }
    expect(canonicalTextFormatting('ab', { spans: [{ start: 0, end: 2, link: 'x'.repeat(64) }] }).spans).toEqual([{ start: 0, end: 2, link: 'x'.repeat(64) }])
  })

  it('makes a changed link a changed scene, and a save gives back what a load reads', () => {
    const a = text({ spans: [{ start: 0, end: 4, link: 'F1' }] })
    const b = text({ spans: [{ start: 0, end: 4, link: 'F2' }] })
    expect(sceneEqual({ frames: [], objects: [a] }, { frames: [], objects: [b] })).toBe(false)
    const doc = board([a, text({ id: 'r', text: '', blocks: [{ type: 'bulletList', items: [{ blocks: [{ type: 'paragraph', content: [{ text: 'Side A', link: 'F1' }] }] }] }] })])
    const stored = serializeDoc(doc)
    expect(stored.version).toBe(3) // (the bullet list's own fence; links add none)
    expect(parseDoc(stored)!.objects).toEqual(parseDoc(JSON.parse(JSON.stringify(stored)))!.objects)
    const compactOnly = serializeDoc(board([a]))
    expect(compactOnly.version).toBe(2) // a frame; a link alone needs no version 3
    expect(parseDoc(compactOnly)!.objects[0]).toMatchObject({ spans: [{ start: 0, end: 4, link: 'F1' }] })
  })
})

describe('links to frames that are not there (L3, L10, L12)', () => {
  it('a load drops a link naming no frame of the board, as a dangling owner', () => {
    const doc = parseDoc(serializeDoc(board([
      text({ spans: [{ start: 0, end: 4, link: 'F1' }, { start: 4, end: 8, link: 'gone', italic: true }] }),
      text({ id: 'r', text: '', blocks: [{ type: 'blockquote', blocks: [{ type: 'paragraph', content: [{ text: 'a', link: 'gone' }, { text: 'b' }] }] }] }),
    ])))!
    expect(doc.objects[0]).toMatchObject({ spans: [{ start: 0, end: 4, link: 'F1' }, { start: 4, end: 8, italic: true }] })
    expect((doc.objects[1] as TextRecord).blocks).toEqual([{ type: 'blockquote', blocks: [{ type: 'paragraph', content: [{ text: 'ab' }] }] }])
  })

  it('keeps every link when asked to (a clipboard payload is checked against the board it lands on, not its own frames)', () => {
    const doc = parseDoc(serializeDoc(board([text({ spans: [{ start: 0, end: 4, link: 'elsewhere' }] })], [])), { keepLinks: true })!
    expect(doc.objects[0]).toMatchObject({ spans: [{ start: 0, end: 4, link: 'elsewhere' }] })
  })

  it('keepLinks drops the links the test rejects, merging what is left, and gives back the same record when nothing goes', () => {
    const compact = text({ text: 'abcd', spans: [{ start: 0, end: 2, link: 'F1', bold: true }, { start: 2, end: 4, link: 'F2', bold: true }] })
    expect(keepLinks(compact, (id) => id === 'F1')).toEqual({ ...compact, spans: [{ start: 0, end: 2, bold: true, link: 'F1' }, { start: 2, end: 4, bold: true }] })
    expect(keepLinks(compact, () => false).spans).toEqual([{ start: 0, end: 4, bold: true }])
    expect(keepLinks(compact, () => true)).toBe(compact)
    const plain = text()
    expect(keepLinks(plain, () => false)).toBe(plain)
    const rich: BlockNode[] = [{ type: 'taskList', items: [{ checked: true, blocks: [{ type: 'heading', level: 2, content: [{ text: 'x', link: 'F2' }, { text: 'y' }] }] }] }]
    expect(keepLinks(text({ text: 'xy', blocks: rich }), (id) => id === 'F1').blocks).toEqual([{ type: 'taskList', items: [{ checked: true, blocks: [{ type: 'heading', level: 2, content: [{ text: 'xy' }] }] }] }])
  })

  it('linkTargets lists the frames a text links to, in reading order, each once', () => {
    expect(linkTargets(text({ text: 'abcdef', spans: [{ start: 0, end: 1, link: 'B' }, { start: 2, end: 3, link: 'A' }, { start: 4, end: 5, link: 'B' }] }))).toEqual(['B', 'A'])
    expect(linkTargets(text({ text: 'xy', blocks: [{ type: 'paragraph', content: [{ text: 'x', link: 'C' }] }, { type: 'codeBlock', text: 'y' }] }))).toEqual(['C'])
    expect(linkTargets(text())).toEqual([])
  })
})
