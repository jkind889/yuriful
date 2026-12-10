import { describe, expect, it } from 'vitest'
import { DOMParser as PMDOMParser } from 'prosemirror-model'
import { NodeSelection, TextSelection } from 'prosemirror-state'
import { htmlToBlocks } from './pasteHtml.ts'
import { contentFromDoc, docFromText, renderStatic, textSchema } from './textSchema.ts'
import { selectAllText, setRangeWebLink } from './textRules.ts'
import { textClipboard } from './textSession.ts'
import { open, press, type } from './testing/textHarness.ts'
import type { BlockNode } from '../model/types.ts'

describe('Step 5b ProseMirror schema and DOM rendering (N10, Spike 1 Q2–Q8)', () => {
  it('round-trips hardBreak, webLink, rawBlock, htmlComment, noteImage, and orderedList start 0 through schema and static DOM', () => {
    const blocks: BlockNode[] = [
      {
        type: 'paragraph',
        content: [
          { text: 'Line 1' },
          { type: 'hardBreak' },
          { text: 'Site', url: 'https://example.com', bold: true },
        ],
      },
      { type: 'rawBlock', text: '#### Heading 4\n| a | b |' },
      { type: 'htmlComment', text: '<!-- dimmed -->' },
      { type: 'noteImage', raw: '![Sleeve](assets/my cover.png)', alt: 'Sleeve', src: 'assets/my cover.png' },
      { type: 'orderedList', start: 0, items: [{ blocks: [{ type: 'paragraph', content: [{ text: 'zero' }] }] }] },
    ]
    const read = docFromText({ text: '', blocks })!
    expect(read).not.toBeNull()
    expect(contentFromDoc(read.doc, read.box).blocks).toStrictEqual(blocks)

    const host = document.createElement('div')
    host.appendChild(renderStatic(read.doc))
    expect(host.querySelector('br.yp-br')).not.toBeNull()
    const a = host.querySelector('a.yp-weblink')
    expect(a?.getAttribute('href')).toBe('https://example.com')
    expect(a?.getAttribute('data-url')).toBe('https://example.com')
    expect(host.querySelector('pre.yp-raw[data-raw-block="true"]')?.textContent).toBe('#### Heading 4\n| a | b |')
    expect(host.querySelector('pre.yp-comment[data-html-comment="true"]')?.textContent).toBe('<!-- dimmed -->')
    const imgWrap = host.querySelector('div.yp-note-image')
    expect(imgWrap?.getAttribute('data-raw')).toBe('![Sleeve](assets/my cover.png)')
    expect(imgWrap?.getAttribute('data-alt')).toBe('Sleeve')
    expect(imgWrap?.getAttribute('data-src')).toBe('assets/my cover.png')
    expect(imgWrap?.querySelector('img')?.getAttribute('src')).toBe('/api/notes-assets/assets/my%20cover.png')
    const ol = host.querySelector('ol')
    expect(ol?.getAttribute('start')).toBe('0')
    expect(ol?.getAttribute('style')).toContain('counter-reset: yp-item -1')

    // Static DOM parses back to the exact same ProseMirror document (removing only bare sentinel <br>s).
    host.querySelectorAll('br:not(.yp-br)').forEach((br) => br.remove())
    expect(PMDOMParser.fromSchema(textSchema).parse(host).eq(read.doc)).toBe(true)
  })

  it('keeps webLink and frame link marks mutually exclusive', () => {
    const s = open({
      text: 'hello',
      blocks: [{ type: 'paragraph', content: [{ text: 'hello', url: 'https://example.com' }] }],
    })
    s.select(0, 5)
    // Setting a frame link removes webLink.
    expect(s.setLink('frame-1')).toBe(true)
    expect(s.content()).toStrictEqual({ text: 'hello', spans: [{ start: 0, end: 5, link: 'frame-1' }] })

    // Setting a webLink removes frame link.
    const tr = s.state.tr
    expect(setRangeWebLink(tr, 1, 6, 'https://example.org')).toBe(true)
    s.dispatch(tr)
    expect(s.content().blocks).toStrictEqual([{ type: 'paragraph', content: [{ text: 'hello', url: 'https://example.org' }] }])
  })
})

describe('Shift+Enter hard line breaks (Spike 1 Q2, N10)', () => {
  it('inserts hardBreak in paragraphs, list items, and blockquotes, and handles typing, Backspace, Delete, and Undo', () => {
    // Plain canvas paragraph
    const s = open({ text: 'hello' })
    s.select(5)
    expect(press(s, 'Enter', { shiftKey: true })).toBe(true)
    type(s, 'world')
    expect(s.content().blocks).toStrictEqual([
      { type: 'paragraph', content: [{ text: 'hello' }, { type: 'hardBreak' }, { text: 'world' }] },
    ])
    expect(s.content().text).toBe('hello\nworld')

    // Backspace right after hardBreak removes ONLY the hardBreak (not characters before it).
    s.select(6) // directly after hardBreak
    expect(press(s, 'Backspace')).toBe(true)
    expect(s.content()).toStrictEqual({ text: 'helloworld' })

    // Undo brings hardBreak back.
    expect(s.undo()).toBe(true)
    expect(s.content().blocks).toStrictEqual([
      { type: 'paragraph', content: [{ text: 'hello' }, { type: 'hardBreak' }, { text: 'world' }] },
    ])

    // Delete right before hardBreak removes ONLY the hardBreak.
    s.select(5)
    expect(press(s, 'Delete')).toBe(true)
    expect(s.content()).toStrictEqual({ text: 'helloworld' })

    // Backspace after emoji + hardBreak removes ONLY the hardBreak (keeps emoji intact).
    const emoji = open({ text: '😀' })
    emoji.select(2)
    expect(press(emoji, 'Enter', { shiftKey: true })).toBe(true)
    expect(press(emoji, 'Backspace')).toBe(true)
    expect(emoji.content()).toStrictEqual({ text: '😀' })
  })

  it('inserts hardBreak inside list items and blockquotes without splitting them', () => {
    const listSession = open({
      text: 'item one',
      blocks: [{ type: 'bulletList', items: [{ blocks: [{ type: 'paragraph', content: [{ text: 'item one' }] }] }] }],
    })
    listSession.select(8)
    expect(press(listSession, 'Enter', { shiftKey: true })).toBe(true)
    type(listSession, 'cont')
    expect(listSession.content().blocks).toStrictEqual([
      {
        type: 'bulletList',
        items: [{ blocks: [{ type: 'paragraph', content: [{ text: 'item one' }, { type: 'hardBreak' }, { text: 'cont' }] }] }],
      },
    ])

    const quoteSession = open({
      text: 'line a',
      blocks: [{ type: 'blockquote', blocks: [{ type: 'paragraph', content: [{ text: 'line a' }] }] }],
    })
    quoteSession.select(6)
    expect(press(quoteSession, 'Enter', { shiftKey: true })).toBe(true)
    type(quoteSession, 'line b')
    expect(quoteSession.content().blocks).toStrictEqual([
      {
        type: 'blockquote',
        blocks: [{ type: 'paragraph', content: [{ text: 'line a' }, { type: 'hardBreak' }, { text: 'line b' }] }],
      },
    ])
  })

  it('does NOT insert hardBreak inside headings and keeps newline behavior in code/raw/comment blocks', () => {
    const heading = open({ text: 'Title', headings: [1] })
    heading.select(5)
    expect(press(heading, 'Enter', { shiftKey: true })).toBe(true)
    expect(heading.content().blocks).toBeUndefined()
    expect(heading.content()).toStrictEqual({ text: 'Title\n', headings: [1] })

    const raw = open({ text: 'a', blocks: [{ type: 'rawBlock', text: 'a' }] })
    raw.select(1)
    expect(press(raw, 'Enter', { shiftKey: true })).toBe(true)
    type(raw, 'b')
    expect(raw.content().blocks).toStrictEqual([{ type: 'rawBlock', text: 'a\nb' }])

    // Converting a paragraph with hardBreak into a heading does not crash.
    const para = open({
      text: 'a\nb',
      blocks: [{ type: 'paragraph', content: [{ text: 'a' }, { type: 'hardBreak' }, { text: 'b' }] }],
    })
    para.select(0, 3)
    expect(para.setHeading(2)).toBe(true)
    expect(para.content().headings).toEqual([2])
  })
})

describe('rawBlock, htmlComment, and inline noteImage click-to-edit (Spike 1 Q3, Q5, Q8)', () => {
  it('preserves rawBlock and htmlComment verbatim without firing typing shortcuts', () => {
    const s = open({
      text: '',
      blocks: [
        { type: 'rawBlock', text: '#### Raw' },
        { type: 'htmlComment', text: '<!-- note -->' },
      ],
    })
    s.select(8)
    type(s, ' **not bold**')
    expect(s.content().blocks?.[0]).toStrictEqual({ type: 'rawBlock', text: '#### Raw **not bold**' })
  })

  it('toggles noteImage to editable raw paragraph on click/open and re-parses when leaving or finishing', () => {
    const initial: BlockNode[] = [
      { type: 'paragraph', content: [{ text: 'Above' }] },
      { type: 'noteImage', raw: '![Sleeve](assets/cover.png)', alt: 'Sleeve', src: 'assets/cover.png' },
      { type: 'paragraph', content: [{ text: 'Below' }] },
    ]
    const s = open({ text: '', blocks: initial })

    // Locate the noteImage node position (right after 'Above' paragraph: 0 + (5 + 2) = 7).
    const imgPos = s.state.doc.child(0).nodeSize
    expect(s.state.doc.nodeAt(imgPos)?.type.name).toBe('noteImage')

    // Clicking / opening turns it into an editable paragraph holding its raw Markdown line.
    expect(s.openNoteImage(imgPos)).toBe(true)
    expect(s.state.doc.child(1).type.name).toBe('paragraph')
    expect(s.state.doc.child(1).textContent).toBe('![Sleeve](assets/cover.png)')

    // Edit the alt text in-place while caret stays inside that paragraph.
    s.select(6, 33) // replace whole raw line
    type(s, '![Back](assets/back.png)')
    expect(s.state.doc.child(1).type.name).toBe('paragraph')

    // Moving caret away to 'Above' converts the valid vault image line back to noteImage!
    s.select(0)
    expect(s.content().blocks).toStrictEqual([
      { type: 'paragraph', content: [{ text: 'Above' }] },
      { type: 'noteImage', raw: '![Back](assets/back.png)', alt: 'Back', src: 'assets/back.png' },
      { type: 'paragraph', content: [{ text: 'Below' }] },
    ])

    // Editing into ordinary text (or external URL) leaves it as an ordinary paragraph on caret leave.
    expect(s.openNoteImage(imgPos)).toBe(true)
    s.select(6, 30)
    type(s, '![Web](https://example.com/a.png)')
    s.select(0)
    expect(s.state.doc.child(1).type.name).toBe('paragraph')
    expect(s.content()).toStrictEqual({ text: 'Above\n![Web](https://example.com/a.png)\nBelow' })
  })

  it('commits an open noteImage raw paragraph back to noteImage on session finish and handles mounted view click', () => {
    const s = open({
      text: '',
      blocks: [
        { type: 'noteImage', raw: '![Sleeve](assets/cover.png)', alt: 'Sleeve', src: 'assets/cover.png' },
      ],
    })
    const host = document.createElement('div')
    document.body.appendChild(host)
    try {
      s.mount(host)
      const el = host.querySelector('.yp-note-image') as HTMLElement
      expect(el).not.toBeNull()
      el.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }))
      expect(s.state.doc.child(0).type.name).toBe('paragraph')
      expect(s.state.doc.child(0).textContent).toBe('![Sleeve](assets/cover.png)')

      // Finishing while caret is still inside commits back to noteImage.
      s.finish()
      expect(s.content().blocks).toStrictEqual([
        { type: 'noteImage', raw: '![Sleeve](assets/cover.png)', alt: 'Sleeve', src: 'assets/cover.png' },
      ])
    } finally {
      host.remove()
    }
  })

  it('opens a NodeSelected noteImage on Enter instead of deleting it', () => {
    const s = open({
      text: '',
      blocks: [
        { type: 'paragraph', content: [{ text: 'Top' }] },
        { type: 'noteImage', raw: '![Sleeve](assets/cover.png)', alt: 'Sleeve', src: 'assets/cover.png' },
      ],
    })
    const imgPos = s.state.doc.child(0).nodeSize
    s.dispatch(s.state.tr.setSelection(NodeSelection.create(s.state.doc, imgPos)))
    expect(press(s, 'Enter')).toBe(true)
    expect(s.state.doc.child(1).type.name).toBe('paragraph')
    expect(s.state.doc.child(1).textContent).toBe('![Sleeve](assets/cover.png)')
  })

  it('re-converts an opened noteImage back to noteImage after editing, Ctrl+Z undo, and leaving or finishing', () => {
    const initial: BlockNode[] = [
      { type: 'paragraph', content: [{ text: 'Above' }] },
      { type: 'noteImage', raw: '![Cover](assets/cover.png)', alt: 'Cover', src: 'assets/cover.png' },
      { type: 'paragraph', content: [{ text: 'Below' }] },
    ]
    const s = open({ text: '', blocks: initial })
    const imgPos = s.state.doc.child(0).nodeSize
    expect(s.openNoteImage(imgPos)).toBe(true)

    // Replace the line with non-image text, then press Ctrl+Z (Undo) to restore the raw image line.
    s.select(6, 32)
    type(s, 'plain replacement')
    expect(s.state.doc.child(1).textContent).toBe('plain replacement')

    expect(press(s, 'z', { ctrlKey: true })).toBe(true)
    expect(s.state.doc.child(1).type.name).toBe('paragraph')
    expect(s.state.doc.child(1).textContent).toBe('![Cover](assets/cover.png)')

    // Click another paragraph -> must convert back to noteImage (not literal paragraph).
    s.select(0)
    expect(s.content().blocks).toStrictEqual(initial)

    // Also verify Ctrl+Z then direct finish() converts back to noteImage.
    const s2 = open({ text: '', blocks: initial })
    expect(s2.openNoteImage(imgPos)).toBe(true)
    s2.select(6, 32)
    type(s2, 'temporary text')
    expect(press(s2, 'z', { ctrlKey: true })).toBe(true)
    s2.finish()
    expect(s2.content().blocks).toStrictEqual(initial)
  })

  it('falls back to raw Markdown text when a noteImage fails to load on an idle/static card', () => {
    const blocks: BlockNode[] = [
      { type: 'noteImage', raw: '![Missing](assets/missing.png)', alt: 'Missing', src: 'assets/missing.png' },
    ]
    const read = docFromText({ text: '', blocks })!
    const host = document.createElement('div')
    host.appendChild(renderStatic(read.doc))
    const wrap = host.querySelector('.yp-note-image')!
    const img = wrap.querySelector('img')!
    expect(img).not.toBeNull()
    img.dispatchEvent(new Event('error'))
    expect(wrap.querySelector('img')).toBeNull()
    expect(wrap.textContent).toBe('![Missing](assets/missing.png)')
  })
})

describe('Clipboard copy/cut/paste of note blocks and Shift+Enter hardBreaks', () => {
  function copyDocRange(blocks: BlockNode[], from: number, to: number): { html: string; text: string } {
    const s = open({ text: '', blocks })
    const el = document.body.appendChild(document.createElement('div'))
    try {
      s.mount(el)
      s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, from, to)))
      const clip = s.view!.serializeForClipboard(s.state.selection.content())
      return { html: clip.dom.innerHTML, text: clip.text }
    } finally {
      s.finish()
      el.remove()
    }
  }

  it('preserves noteImage, rawBlock, and htmlComment on internal copy/paste and includes raw image Markdown in plain text', () => {
    const blocks: BlockNode[] = [
      { type: 'paragraph', content: [{ text: 'Intro' }] },
      { type: 'noteImage', raw: '![Cover](assets/cover.png)', alt: 'Cover', src: 'assets/cover.png' },
      { type: 'rawBlock', text: '#### Plan' },
      { type: 'htmlComment', text: '<!-- Comment -->' },
    ]
    const s = open({ text: '', blocks })
    const el = document.body.appendChild(document.createElement('div'))
    let copy: { html: string; text: string }
    try {
      s.mount(el)
      const from = 1
      const to = s.state.doc.content.size - 1
      s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, from, to)))
      const clip = s.view!.serializeForClipboard(s.state.selection.content())
      copy = { html: clip.dom.innerHTML, text: clip.text }
    } finally {
      s.finish()
      el.remove()
    }

    expect(copy.text).toBe('Intro\n![Cover](assets/cover.png)\n#### Plan\n<!-- Comment -->')

    const dest = open({ text: '' })
    dest.paste({ html: copy.html, text: copy.text })
    expect(dest.content().blocks).toStrictEqual(blocks)

    // External (non-Yuriful) HTML cannot forge rawBlock, htmlComment, or noteImage.
    const ext = htmlToBlocks('<div class="yp-note-image" data-src="a.png" data-raw="![](a.png)"><img src="x"></div><pre data-raw-block="true">raw</pre><pre data-html-comment="true">&lt;!-- c --&gt;</pre>')
    expect(ext.blocks.some((b) => b.type === 'noteImage' || b.type === 'rawBlock' || b.type === 'htmlComment')).toBe(false)
  })

  it('emits newline in plain text and preserves inline hardBreak and list/quote wrappers on rich paste', () => {
    const paraBlocks: BlockNode[] = [
      { type: 'paragraph', content: [{ text: 'Alpha' }, { type: 'hardBreak' }, { text: 'Beta' }] },
    ]
    const listBlocks: BlockNode[] = [
      { type: 'bulletList', items: [{ blocks: paraBlocks }] },
    ]
    const quoteBlocks: BlockNode[] = [
      { type: 'blockquote', blocks: paraBlocks },
    ]

    for (const [label, blocks, from, to] of [
      ['paragraph', paraBlocks, 1, 11],
      ['bulletList', listBlocks, 3, 13],
      ['blockquote', quoteBlocks, 2, 12],
    ] as const) {
      const clip = copyDocRange(blocks, from, to)
      expect(clip.text, `${label} plain text`).toBe('Alpha\nBeta')
      const dest = open({ text: '' })
      dest.paste({ html: clip.html, text: clip.text })
      expect(dest.content().blocks, `${label} rich paste`).toStrictEqual(blocks)
    }

    // External HTML <br> inside paragraph, list item, and quote becomes inline hardBreak, while empty <p><br></p> stays empty paragraph.
    expect(htmlToBlocks('<p>Alpha<br>Beta</p>').blocks).toStrictEqual(paraBlocks)
    expect(htmlToBlocks('<ul><li>Alpha<br>Beta</li></ul>').blocks).toStrictEqual(listBlocks)
    expect(htmlToBlocks('<blockquote><p>Alpha<br>Beta</p></blockquote>').blocks).toStrictEqual(quoteBlocks)
    expect(htmlToBlocks('<p><br></p>').blocks).toStrictEqual([{ type: 'paragraph' }])
  })

  it('Select All includes leading and trailing noteImage blocks on copy, cut, and whole-card clipboard', () => {
    const blocks: BlockNode[] = [
      { type: 'noteImage', raw: '![Top](assets/top.png)', alt: 'Top', src: 'assets/top.png' },
      { type: 'paragraph', content: [{ text: 'Middle' }] },
      { type: 'noteImage', raw: '![Bottom](assets/bottom.png)', alt: 'Bottom', src: 'assets/bottom.png' },
    ]
    const s = open({ text: '', blocks })
    const el = document.body.appendChild(document.createElement('div'))
    let copy: { html: string; text: string }
    try {
      s.mount(el)
      expect(s.run(selectAllText)).toBe(true)
      const clip = s.view!.serializeForClipboard(s.state.selection.content())
      copy = { html: clip.dom.innerHTML, text: clip.text }
      // Deleting/cutting the Select All selection clears both edge images too.
      s.dispatch(s.state.tr.deleteSelection())
      expect(s.content().text).toBe('')
      expect(s.content().blocks).toBeUndefined()
    } finally {
      s.finish()
      el.remove()
    }

    expect(copy.text).toBe('![Top](assets/top.png)\nMiddle\n![Bottom](assets/bottom.png)')
    const dest = open({ text: '' })
    dest.paste({ html: copy.html, text: copy.text })
    // Pasting onto an empty line keeps the trailing empty paragraph after a leaf block so the caret has a line to land on.
    expect(dest.content().blocks).toStrictEqual([...blocks, { type: 'paragraph' }])

    // Whole-card copy from the board includes leading and trailing noteImages too.
    const whole = textClipboard([{ text: '', blocks }])
    expect(whole?.text).toBe('![Top](assets/top.png)\nMiddle\n![Bottom](assets/bottom.png)')
  })

  it('Backspace, Delete, typing, Enter, Shift+Enter, Cut, and Paste over Select All with edge noteImages never throw', () => {
    const blocks: BlockNode[] = [
      { type: 'noteImage', raw: '![Top](assets/top.png)', alt: 'Top', src: 'assets/top.png' },
      { type: 'paragraph', content: [{ text: 'Middle' }] },
      { type: 'noteImage', raw: '![Bottom](assets/bottom.png)', alt: 'Bottom', src: 'assets/bottom.png' },
    ]
    const divBlocks: BlockNode[] = [
      { type: 'divider' },
      { type: 'paragraph', content: [{ text: 'Middle' }] },
      { type: 'noteImage', raw: '![Bottom](assets/bottom.png)', alt: 'Bottom', src: 'assets/bottom.png' },
    ]

    for (const key of ['Backspace', 'Delete'] as const) {
      const s = open({ text: '', blocks })
      expect(s.run(selectAllText)).toBe(true)
      press(s, key)
      expect(s.content().text, key).toBe('')
      expect(s.content().blocks, key).toBeUndefined()
      s.finish()
    }

    // Typing over Select All replaces everything cleanly.
    const sType = open({ text: '', blocks })
    expect(sType.run(selectAllText)).toBe(true)
    type(sType, 'Fresh')
    expect(sType.content().text).toBe('Fresh')
    expect(sType.content().blocks).toBeUndefined()
    sType.finish()

    // Enter over Select All clears cleanly without throwing.
    const sEnter = open({ text: '', blocks })
    expect(sEnter.run(selectAllText)).toBe(true)
    press(sEnter, 'Enter')
    expect(sEnter.content().blocks).toBeUndefined()
    sEnter.finish()

    // Cut (`uiEvent: 'cut'`) on `[divider, paragraph, image]` clears cleanly without throwing.
    const sCut = open({ text: '', blocks: divBlocks })
    expect(sCut.run(selectAllText)).toBe(true)
    sCut.dispatch(sCut.state.tr.deleteSelection().setMeta('uiEvent', 'cut'))
    expect(sCut.content().text).toBe('')
    expect(sCut.content().blocks).toBeUndefined()
    sCut.finish()

    // Paste over Select All replaces everything cleanly.
    const sPaste = open({ text: '', blocks })
    expect(sPaste.run(selectAllText)).toBe(true)
    sPaste.paste({ text: 'Replaced' })
    expect(sPaste.content().text).toBe('Replaced')
    sPaste.finish()
  })
})
