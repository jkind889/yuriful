import { describe, expect, it } from 'vitest'
import { CAPTURE_LIMIT_BYTES, CAPTURE_VIDEO_LIMIT_BYTES, captureOf, groupsOf, kindOf, nameOf, refusalOf, safeHref, siteOf, whenOf } from './inbox.ts'
import type { InboxItem } from './inbox.ts'

const item = (id: string, over: Partial<InboxItem> = {}): InboxItem => ({ id, text: id, source: 'phone', created: 0, group: '', ...over })
const image = { asset: 'a.png', name: 'a.png', width: 400, height: 300 }

describe('captureOf: what the capture box sends', () => {
  it.each([
    ['', null],
    ['   \n ', null],
    ['a thought', { text: 'a thought' }],
    ['  https://example.com/page  ', { url: 'https://example.com/page' }],
    ['HTTP://Example.com', { url: 'HTTP://Example.com' }],
    ['see https://example.com', { text: 'see https://example.com' }],
    ['https://a.com https://b.com', { text: 'https://a.com https://b.com' }],
    ['javascript:alert(1)', { text: 'javascript:alert(1)' }],
    ['ftp://example.com/file', { text: 'ftp://example.com/file' }],
    ['example.com', { text: 'example.com' }],
  ])('%j', (typed, expected) => expect(captureOf(typed)).toEqual(expected))
})

describe('safeHref and siteOf', () => {
  it('opens only http and https', () => {
    expect(safeHref('https://example.com/x')).toBe('https://example.com/x')
    expect(safeHref('http://example.com')).toBe('http://example.com/')
    expect(safeHref('javascript:alert(1)')).toBeNull()
    expect(safeHref('data:text/html,hi')).toBeNull()
    expect(safeHref('not a url')).toBeNull()
    expect(safeHref(undefined)).toBeNull()
    expect(safeHref('')).toBeNull()
  })
  it('names the site without www', () => {
    expect(siteOf('https://www.are.na/block/1')).toBe('are.na')
    expect(siteOf('https://sub.example.com')).toBe('sub.example.com')
  })
})

describe('kindOf', () => {
  it('names a video even before its poster arrives', () => {
    const clip = item('v', { text: '', video: { asset: 'v', name: 'clip.mp4', type: 'video/mp4' } })
    expect(kindOf(clip)).toBe('video')
    expect(nameOf(clip)).toBe('clip.mp4')
  })
  it('a link is a link with or without its preview picture; a picture alone is a picture; else words', () => {
    expect(kindOf(item('l', { url: 'https://a.com', image }))).toBe('link')
    expect(kindOf(item('l', { url: 'https://a.com' }))).toBe('link')
    expect(kindOf(item('p', { image }))).toBe('picture')
    expect(kindOf(item('w'))).toBe('words')
    // An address that cannot be opened is not shown as a link.
    expect(kindOf(item('x', { url: 'javascript:1' }))).toBe('words')
  })
})

describe('groupsOf: the tray reads the inbox board grouping (rule 77b)', () => {
  it('captures not sorted first, then frames in the order their first capture comes, server order kept', () => {
    const items = [item('1', { group: 'Light' }), item('2'), item('3', { group: 'Colour' }), item('4', { group: 'Light' }), item('5')]
    expect(groupsOf(items).map((g) => [g.name, g.items.map((i) => i.id)])).toEqual([
      ['', ['2', '5']],
      ['Light', ['1', '4']],
      ['Colour', ['3']],
    ])
  })
  it('no group of loose captures when all are sorted; a name of spaces is not sorted', () => {
    expect(groupsOf([item('1', { group: 'A' })]).map((g) => g.name)).toEqual(['A'])
    expect(groupsOf([item('1', { group: '  ' })]).map((g) => g.name)).toEqual([''])
    expect(groupsOf([item('1', { group: ' A ' }), item('2', { group: 'A' })]).map((g) => g.items.length)).toEqual([2])
  })
  it('leaves out hidden captures and groups left empty', () => {
    const items = [item('1', { group: 'A' }), item('2')]
    expect(groupsOf(items, new Set(['1'])).map((g) => g.name)).toEqual([''])
    expect(groupsOf(items, new Set(['1', '2']))).toEqual([])
    expect(groupsOf([])).toEqual([])
  })
})

describe('whenOf: when a capture came (rule 78)', () => {
  const now = new Date(2026, 11, 13, 15, 30).getTime()
  it.each([
    [new Date(2026, 11, 13, 9, 5), '09:05'],
    [new Date(2026, 11, 13, 0, 0), '00:00'],
    [new Date(2026, 11, 12, 23, 59), 'Yesterday'],
    [new Date(2026, 11, 11, 12, 0), '11 Dec'],
    [new Date(2026, 0, 1, 12, 0), '1 Jan'],
    [new Date(2025, 11, 31, 12, 0), '31 Dec 2025'],
  ])('%s', (at, expected) => expect(whenOf(at.getTime(), now)).toBe(expected))
  it('yesterday across a month and a year', () => {
    expect(whenOf(new Date(2026, 0, 31, 10).getTime(), new Date(2026, 1, 1, 10).getTime())).toBe('Yesterday')
    expect(whenOf(new Date(2025, 11, 31, 10).getTime(), new Date(2026, 0, 1, 10).getTime())).toBe('Yesterday')
  })
})

describe('refusalOf: files the capture box will not send', () => {
  it.each([
    [{ name: 'a.png', size: 10, type: 'image/png' }, null],
    [{ name: 'a.heic', size: 10, type: '' }, null],
    [{ name: 'big.jpg', size: CAPTURE_LIMIT_BYTES, type: 'image/jpeg' }, null],
    [{ name: 'big.jpg', size: CAPTURE_LIMIT_BYTES + 1, type: 'image/jpeg' }, 'big.jpg is larger than 32 MB.'],
    [{ name: 'a.mp4', size: 100 * 1024 * 1024, type: 'video/mp4' }, null],
    [{ name: 'a.WEBM', size: CAPTURE_VIDEO_LIMIT_BYTES, type: '' }, null],
    [{ name: 'a.webm', size: CAPTURE_VIDEO_LIMIT_BYTES + 1, type: 'video/webm' }, 'a.webm is larger than 100 MB.'],
    [{ name: 'a.mp4', size: 10, type: 'video/quicktime' }, 'a.mp4 is not a picture or an MP4 or WebM video.'],
    [{ name: 'notes.pdf', size: 10, type: 'application/pdf' }, 'notes.pdf is not a picture or an MP4 or WebM video.'],
  ])('%j', (file, expected) => expect(refusalOf(file)).toBe(expected))
})

describe('nameOf', () => {
  it('the words in one line, else the picture name, else the site', () => {
    expect(nameOf(item('1', { text: ' two\n lines ' }))).toBe('two lines')
    expect(nameOf(item('1', { text: '', image }))).toBe('a.png')
    expect(nameOf(item('1', { text: '', url: 'https://www.a.com/x' }))).toBe('a.com')
    expect(nameOf(item('1', { text: 'x'.repeat(80) }))).toHaveLength(60)
  })
})
