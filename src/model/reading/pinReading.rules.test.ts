import { describe, expect, it } from 'vitest'
import { boardToMarkdown } from './boardToMarkdown.ts'
import { asGivenOrder, assertLoadableDoc, makeCaption, makeDoc, makeImage, openingHeader, standaloneAnchors } from './reading.testkit.ts'

/**
 * Pins in the reading form (agent canvas spec rules 71 and R1): each pin of an image is a list item
 * under the image's line with its region in source pixels, "outside the crop" when the crop shows none
 * of it, and its words; one empty line, then the image's anchor.
 */
const FILE = 'Pins.board.jsonl'
const TITLE = 'Pins'
const files = new Map<string, string | null>([['a1', 'sleeve-a1.png'], ['gone', null]])
const render = (doc: Parameters<typeof boardToMarkdown>[0]) => boardToMarkdown(doc, { file: FILE, imageFiles: files, order: asGivenOrder })

describe('pins in the reading form', () => {
  it('writes each pin with its region and words, in the order they were made, then the anchor after one empty line', () => {
    const doc = makeDoc({
      title: TITLE,
      objects: [
        makeImage('i1', {
          assetId: 'a1',
          pins: [
            { id: 'p1', region: { x: 20, y: 10.5, width: 40, height: 20 }, words: 'this spacing' },
            { id: 'p2', region: { x: 0, y: 0, width: 5, height: 5 }, words: 'the *grain*\nhere [too]' },
          ],
        }),
      ],
    })
    assertLoadableDoc(doc, 'pins')
    const md = render(doc)
    expect(md).toBe(
      `${openingHeader(FILE, TITLE)}\n\n![sleeve.png](<../assets/sleeve-a1.png>)\n` +
        '- Annotation (region x 20, y 10.5, 40 × 20 px): this spacing\n' +
        '- Annotation (region x 0, y 0, 5 × 5 px): the \\*grain\\* here \\[too\\]\n' +
        '\n^i1\n',
    )
    expect(standaloneAnchors(md)).toEqual(['^i1'])
  })

  it('R1: a pin the crop shows none of is still written, marked outside the crop; a partly shown one is not', () => {
    const doc = makeDoc({
      title: TITLE,
      objects: [
        makeImage('i1', {
          assetId: 'a1',
          crop: { x: 50, y: 0, width: 100, height: 100 },
          pins: [
            { id: 'p1', region: { x: 0, y: 0, width: 20, height: 20 }, words: 'cropped away' },
            { id: 'p2', region: { x: 40, y: 0, width: 20, height: 20 }, words: 'half shown' },
          ],
        }),
        makeCaption('c1', 'i1', 'Sleeve'),
      ],
    })
    expect(render(doc)).toBe(
      `${openingHeader(FILE, TITLE)}\n\n![sleeve.png](<../assets/sleeve-a1.png>)\n` +
        '- Annotation (region x 0, y 0, 20 × 20 px, outside the crop): cropped away\n' +
        '- Annotation (region x 40, y 0, 20 × 20 px): half shown\n' +
        '\n^i1\n\n*Caption:*\nSleeve\n^c1\n',
    )
  })

  it('an image whose file is missing still gives its pins', () => {
    const doc = makeDoc({ title: TITLE, objects: [makeImage('i1', { assetId: 'gone', pins: [{ id: 'p', region: { x: 1, y: 2, width: 3, height: 4 }, words: 'still here' }] })] })
    expect(render(doc)).toBe(`${openingHeader(FILE, TITLE)}\n\n*(image: file missing)*\n- Annotation (region x 1, y 2, 3 × 4 px): still here\n\n^i1\n`)
  })

  it('an image without pins is written as before', () => {
    const doc = makeDoc({ title: TITLE, objects: [makeImage('i1', { assetId: 'a1' })] })
    expect(render(doc)).toBe(`${openingHeader(FILE, TITLE)}\n\n![sleeve.png](<../assets/sleeve-a1.png>)\n^i1\n`)
  })
})
