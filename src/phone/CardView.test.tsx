// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deferred } from '../editor/testing/fakes.ts'
import type { TextRecord } from '../model/types.ts'
import { VAULT_HEADER } from '../persistence/vaultApi.ts'
import { CardView } from './CardView.tsx'
import type { PhoneCard, PhonePicture, PhoneText } from './contract.ts'

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  })
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const makeImage = (overrides: Partial<PhonePicture> = {}): PhonePicture => ({
  id: 'img-1',
  frameId: 'f-1',
  kind: 'image',
  assetId: 'asset-1',
  fileName: 'wave-a1.png',
  alt: 'Glass wave',
  caption: 'Stillwater 0.45 s after a kick',
  ...overrides,
})

const makeVideo = (overrides: Partial<PhonePicture> = {}): PhonePicture => ({
  id: 'vid-1',
  frameId: 'f-1',
  kind: 'video',
  assetId: 'asset-v1',
  fileName: 'clip-v1.mp4',
  alt: 'Water clip',
  caption: 'Slow motion splash',
  ...overrides,
})

const makeText = (record: Partial<TextRecord> = {}, id = 'txt-1'): PhoneText => ({
  id,
  frameId: 'f-1',
  kind: 'text',
  record: {
    id,
    type: 'text',
    left: 0,
    top: 0,
    angle: 0,
    text: 'Plain paragraph',
    fontSize: 8,
    width: 120,
    color: '#111111',
    height: 40,
    ...record,
  },
})

const detailsResponse = (details: { owner?: string; agent?: string; source?: string; colours?: string[]; revision?: string }) =>
  Response.json({
    ok: true,
    details: {
      owner: details.owner ?? '',
      agent: details.agent ?? '',
      source: details.source ?? '',
      colours: details.colours ?? [],
      revision: details.revision ?? 'rev1',
    },
  })

const pointer = (type: string, opts: { pointerId?: number; clientX?: number; clientY?: number; pointerType?: string } = {}) => {
  const ev = new Event(type, { bubbles: true, cancelable: true })
  Object.assign(ev, {
    pointerId: opts.pointerId ?? 1,
    clientX: opts.clientX ?? 0,
    clientY: opts.clientY ?? 0,
    pointerType: opts.pointerType ?? 'touch',
    button: 0,
    isPrimary: true,
  })
  return ev
}

describe('CardView — pictures and videos', () => {
  it('shows an image with its caption, close button, and loads details with the vault key', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      detailsResponse({
        owner: 'Warm morning light on water.',
        agent: 'Pale blue splash over tiled floor.',
        source: 'https://example.com/water-study',
      }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const onClose = vi.fn()
    const card = makeImage()

    await act(async () => {
      root.render(
        <CardView
          cards={[card]}
          current={card.id}
          vault="vault-key-9"
          pictureUrl={() => 'blob:wave'}
          onChange={vi.fn()}
          onClose={onClose}
        />,
      )
    })

    const dialog = container.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()

    const img = container.querySelector('img')
    expect(img?.getAttribute('src')).toBe('blob:wave')
    expect(img?.getAttribute('alt')).toBe('Glass wave')
    expect(container.textContent).toContain('Stillwater 0.45 s after a kick')

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/images/details?asset=asset-1', // the server knows a picture by its ID, never by its file
      expect.objectContaining({
        headers: expect.objectContaining({ [VAULT_HEADER]: 'vault-key-9' }),
      }),
    )

    expect(container.textContent).toContain('Warm morning light on water.')
    expect(container.textContent).toContain('Pale blue splash over tiled floor.')
    const link = container.querySelector('a[href="https://example.com/water-study"]')
    expect(link).not.toBeNull()
    expect(link?.getAttribute('target')).toBe('_blank')
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer')

    // Single card should not show previous/next buttons
    expect(container.querySelector('button[aria-label="Previous item"]')).toBeNull()
    expect(container.querySelector('button[aria-label="Next item"]')).toBeNull()

    const closeBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Close"]')
    expect(closeBtn).not.toBeNull()
    act(() => closeBtn!.click())
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('never turns unsafe or non-web source addresses into links', async () => {
    for (const badSource of ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'blonde-cover.png', 'file:///etc/passwd']) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(detailsResponse({ source: badSource })))
      const card = makeImage({ id: `img-${badSource}` })
      await act(async () => {
        root.render(
          <CardView cards={[card]} current={card.id} pictureUrl={() => 'blob:x'} onChange={vi.fn()} onClose={vi.fn()} />,
        )
      })
      expect(container.textContent).toContain(badSource)
      expect(container.querySelector('a')).toBeNull()
    }
  })

  it('shows nothing extra and no error when details fail or are empty', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network down')))
    const card = makeImage({ caption: 'Only caption' })
    await act(async () => {
      root.render(
        <CardView cards={[card]} current={card.id} pictureUrl={() => 'blob:x'} onChange={vi.fn()} onClose={vi.fn()} />,
      )
    })
    expect(container.textContent).toContain('Only caption')
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.textContent).not.toMatch(/error|reach|failed/i)
  })

  it('ignores a late details answer that arrives after moving to another card', async () => {
    const first = deferred<Response>()
    const second = deferred<Response>()
    const fetchMock = vi.fn((url: string) => (url.includes('asset-a') ? first.promise : second.promise))
    vi.stubGlobal('fetch', fetchMock)

    const cardA = makeImage({ id: 'a', assetId: 'asset-a', caption: 'Card A' })
    const cardB = makeImage({ id: 'b', assetId: 'asset-b', caption: 'Card B' })

    await act(async () => {
      root.render(
        <CardView cards={[cardA, cardB]} current="a" pictureUrl={() => 'blob:x'} onChange={vi.fn()} onClose={vi.fn()} />,
      )
    })

    // Move to card B before card A's details arrive
    await act(async () => {
      root.render(
        <CardView cards={[cardA, cardB]} current="b" pictureUrl={() => 'blob:x'} onChange={vi.fn()} onClose={vi.fn()} />,
      )
    })

    // Card A's slow response resolves late — must be ignored
    await act(async () => {
      first.resolve(detailsResponse({ owner: 'Stale details from A', source: 'https://stale.example' }))
      await Promise.resolve()
    })
    expect(container.textContent).not.toContain('Stale details from A')
    expect(container.querySelector('a[href="https://stale.example"]')).toBeNull()

    // Card B's response resolves and is shown
    await act(async () => {
      second.resolve(detailsResponse({ owner: 'Fresh details for B' }))
      await Promise.resolve()
    })
    expect(container.textContent).toContain('Fresh details for B')
  })

  it('shows a quiet placeholder and caption when pictureUrl returns null', async () => {
    const fetchMock = vi.fn().mockResolvedValue(detailsResponse({}))
    vi.stubGlobal('fetch', fetchMock)
    const card = makeImage({ fileName: null, caption: 'Missing asset caption' })

    await act(async () => {
      root.render(
        <CardView cards={[card]} current={card.id} pictureUrl={() => null} onChange={vi.fn()} onClose={vi.fn()} />,
      )
    })

    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('video')).toBeNull()
    expect(container.textContent).toContain('Missing asset caption')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('renders a video with native controls, playsInline and preload="metadata", without fetching image details', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const card = makeVideo()

    await act(async () => {
      root.render(
        <CardView cards={[card]} current={card.id} pictureUrl={() => 'blob:vid'} onChange={vi.fn()} onClose={vi.fn()} />,
      )
    })

    const video = container.querySelector('video')
    expect(video).not.toBeNull()
    expect(video?.getAttribute('src')).toBe('blob:vid')
    expect(video?.controls).toBe(true)
    expect(video?.playsInline).toBe(true)
    expect(video?.getAttribute('preload')).toBe('metadata')
    expect(container.textContent).toContain('Slow motion splash')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('CardView — text cards', () => {
  it('renders inside Sheet at reading size with every block kind, safe web links, and plain frame/note links', () => {
    const card = makeText({
      fontSize: 6,
      color: '#000000',
      captionBackground: '#ffffff',
      height: 30,
      text: 'ignored when blocks present',
      blocks: [
        { type: 'heading', level: 1, content: [{ text: 'Top Heading' }] },
        { type: 'heading', level: 2, content: [{ text: 'Sub Heading' }] },
        { type: 'heading', level: 3, content: [{ text: 'Minor Heading' }] },
        {
          type: 'paragraph',
          content: [
            { text: 'Bold', bold: true },
            { text: ' ' },
            { text: 'Italic', italic: true },
            { text: ' ' },
            { text: 'Under', underline: true },
            { text: ' ' },
            { text: 'Strike', strike: true },
            { text: ' ' },
            { text: 'inline()', code: true },
            { text: ' ' },
            { text: 'Web link', url: 'https://example.org/docs' },
            { text: ' ' },
            { text: 'Frame link', link: 'frame-42' },
            { text: ' ' },
            { text: 'See [[Studio notes]]' },
          ],
        },
        {
          type: 'bulletList',
          items: [{ blocks: [{ type: 'paragraph', content: [{ text: 'Bullet item' }] }] }],
        },
        {
          type: 'orderedList',
          start: 3,
          items: [{ blocks: [{ type: 'paragraph', content: [{ text: 'Third item' }] }] }],
        },
        {
          type: 'taskList',
          items: [
            { checked: true, blocks: [{ type: 'paragraph', content: [{ text: 'Done task' }] }] },
            { checked: false, blocks: [{ type: 'paragraph', content: [{ text: 'Open task' }] }] },
          ],
        },
        {
          type: 'blockquote',
          blocks: [{ type: 'paragraph', content: [{ text: 'Quoted line' }] }],
        },
        { type: 'codeBlock', text: 'const veryLongIdentifier = 1234567890' },
        { type: 'divider' },
      ],
    })

    act(() => {
      root.render(
        <CardView cards={[card]} current={card.id} pictureUrl={() => null} onChange={vi.fn()} onClose={vi.fn()} />,
      )
    })

    // Rendered inside the shared Sheet
    const sheet = container.querySelector('.phone-sheet[role="dialog"]')
    expect(sheet).not.toBeNull()

    const prose = container.querySelector<HTMLElement>('.yuriful-prose')
    expect(prose).not.toBeNull()
    // Overrides board's tiny size, dark ink, background and fixed height
    expect(prose!.style.color).toBe('')
    expect(prose!.style.backgroundColor).toBe('')
    expect(prose!.style.height).toBe('')
    expect(prose!.classList.contains('is-fixed')).toBe(false)

    // Headings
    expect(prose!.querySelector('h1')?.textContent).toBe('Top Heading')
    expect(prose!.querySelector('h2')?.textContent).toBe('Sub Heading')
    expect(prose!.querySelector('h3')?.textContent).toBe('Minor Heading')

    // Marks
    expect(prose!.querySelector('strong')?.textContent).toBe('Bold')
    expect(prose!.querySelector('em')?.textContent).toBe('Italic')
    expect(prose!.querySelector('u')?.textContent).toBe('Under')
    expect(prose!.querySelector('s')?.textContent).toBe('Strike')
    expect(prose!.querySelector('p code')?.textContent).toBe('inline()')

    // Web link opens in new tab
    const webLink = prose!.querySelector('a[href="https://example.org/docs"]')
    expect(webLink).not.toBeNull()
    expect(webLink?.getAttribute('target')).toBe('_blank')
    expect(webLink?.getAttribute('rel')).toBe('noopener noreferrer')

    // Frame links and note wiki links are plain words (not <a>, not styled .yp-link)
    expect(prose!.textContent).toContain('Frame link')
    expect(prose!.textContent).toContain('See [[Studio notes]]')
    expect(prose!.querySelector('.yp-link')).toBeNull()
    expect(prose!.querySelector('[data-link]')).toBeNull()
    expect(prose!.querySelectorAll('a')).toHaveLength(1)

    // Lists, checklists (not changeable), blockquote, code block, divider
    expect(prose!.querySelector('ul:not(.yp-tasks) li')?.textContent).toBe('Bullet item')
    const ol = prose!.querySelector('ol')
    expect(ol?.getAttribute('start')).toBe('3')
    expect(ol?.querySelector('li')?.textContent).toBe('Third item')

    const tasks = prose!.querySelectorAll<HTMLElement>('li.yp-task')
    expect(tasks).toHaveLength(2)
    expect(tasks[0]!.getAttribute('data-checked')).toBe('true')
    expect(tasks[1]!.getAttribute('data-checked')).toBe('false')
    // Clicking a checkbox does not toggle it
    const check = tasks[1]!.querySelector<HTMLElement>('.yp-check')
    expect(check).not.toBeNull()
    act(() => check!.click())
    expect(tasks[1]!.getAttribute('data-checked')).toBe('false')

    expect(prose!.querySelector('blockquote')?.textContent).toContain('Quoted line')
    expect(prose!.querySelector('pre code')?.textContent).toBe('const veryLongIdentifier = 1234567890')
    expect(prose!.querySelector('hr')).not.toBeNull()
  })
})

describe('CardView — moving between cards (C4)', () => {
  const cards: PhoneCard[] = [
    makeImage({ id: 'c1', fileName: null, caption: 'First' }),
    makeText({ text: 'Second card text' }, 'c2'),
    makeImage({ id: 'c3', fileName: null, caption: 'Third' }),
  ]

  it('moves with previous/next buttons and stops at the ends', () => {
    const onChange = vi.fn()
    act(() => {
      root.render(<CardView cards={cards} current="c1" pictureUrl={() => 'blob:1'} onChange={onChange} onClose={vi.fn()} />)
    })

    const prev = container.querySelector<HTMLButtonElement>('button[aria-label="Previous item"]')!
    const next = container.querySelector<HTMLButtonElement>('button[aria-label="Next item"]')!
    expect(prev.disabled).toBe(true)
    expect(next.disabled).toBe(false)
    expect(container.textContent).toContain('1 of 3')

    act(() => prev.click())
    expect(onChange).not.toHaveBeenCalled()

    act(() => next.click())
    expect(onChange).toHaveBeenCalledWith('c2')

    // At the last card, next is disabled
    onChange.mockClear()
    act(() => {
      root.render(<CardView cards={cards} current="c3" pictureUrl={() => 'blob:3'} onChange={onChange} onClose={vi.fn()} />)
    })
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="Next item"]')!.disabled).toBe(true)
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="Previous item"]')!.disabled).toBe(false)
    act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Previous item"]')!.click())
    expect(onChange).toHaveBeenCalledWith('c2')
  })

  it('swipes sideways on a fitted picture and stops at the ends', () => {
    const onChange = vi.fn()
    act(() => {
      root.render(<CardView cards={cards} current="c1" pictureUrl={() => 'blob:1'} onChange={onChange} onClose={vi.fn()} />)
    })
    const stage = container.querySelector<HTMLElement>('[data-card-stage]')!

    // Swiping right at the first card does nothing (stops at end)
    act(() => {
      stage.dispatchEvent(pointer('pointerdown', { clientX: 80, clientY: 200 }))
      stage.dispatchEvent(pointer('pointermove', { clientX: 200, clientY: 205 }))
      stage.dispatchEvent(pointer('pointerup', { clientX: 200, clientY: 205 }))
    })
    expect(onChange).not.toHaveBeenCalled()

    // Swiping left goes to the next card
    act(() => {
      stage.dispatchEvent(pointer('pointerdown', { clientX: 240, clientY: 200 }))
      stage.dispatchEvent(pointer('pointermove', { clientX: 110, clientY: 204 }))
      stage.dispatchEvent(pointer('pointerup', { clientX: 110, clientY: 204 }))
    })
    expect(onChange).toHaveBeenCalledWith('c2')
  })

  it('swipes sideways on a text card without fighting vertical scrolling', () => {
    const onChange = vi.fn()
    act(() => {
      root.render(<CardView cards={cards} current="c2" pictureUrl={() => null} onChange={onChange} onClose={vi.fn()} />)
    })
    const surface = container.querySelector<HTMLElement>('[data-text-swipe]')!

    // Mostly vertical movement does not trigger card change
    act(() => {
      surface.dispatchEvent(pointer('pointerdown', { clientX: 200, clientY: 200 }))
      surface.dispatchEvent(pointer('pointermove', { clientX: 220, clientY: 80 }))
      surface.dispatchEvent(pointer('pointerup', { clientX: 220, clientY: 80 }))
    })
    expect(onChange).not.toHaveBeenCalled()

    // Clear horizontal swipe goes to previous card
    act(() => {
      surface.dispatchEvent(pointer('pointerdown', { clientX: 80, clientY: 200 }))
      surface.dispatchEvent(pointer('pointermove', { clientX: 210, clientY: 205 }))
      surface.dispatchEvent(pointer('pointerup', { clientX: 210, clientY: 205 }))
    })
    expect(onChange).toHaveBeenCalledWith('c1')
  })

  it('prevents iOS Safari gesturestart, double-taps to zoom in and back, and pans instead of swiping while zoomed', () => {
    const onChange = vi.fn()
    act(() => {
      root.render(<CardView cards={cards} current="c1" pictureUrl={() => 'blob:1'} onChange={onChange} onClose={vi.fn()} />)
    })
    const stage = container.querySelector<HTMLElement>('[data-card-stage]')!
    const img = container.querySelector<HTMLImageElement>('img')!

    // iOS Safari gesturestart is prevented
    const gesture = new Event('gesturestart', { bubbles: true, cancelable: true })
    stage.dispatchEvent(gesture)
    expect(gesture.defaultPrevented).toBe(true)

    // Double tap zooms in
    act(() => {
      stage.dispatchEvent(pointer('pointerdown', { clientX: 180, clientY: 200 }))
      stage.dispatchEvent(pointer('pointerup', { clientX: 180, clientY: 200 }))
      stage.dispatchEvent(pointer('pointerdown', { clientX: 182, clientY: 201 }))
      stage.dispatchEvent(pointer('pointerup', { clientX: 182, clientY: 201 }))
    })
    expect(img.style.transform).toContain('scale(2.5)')

    // While zoomed in, a sideways drag pans rather than switching cards
    act(() => {
      stage.dispatchEvent(pointer('pointerdown', { clientX: 240, clientY: 200 }))
      stage.dispatchEvent(pointer('pointermove', { clientX: 100, clientY: 200 }))
      stage.dispatchEvent(pointer('pointerup', { clientX: 100, clientY: 200 }))
    })
    expect(onChange).not.toHaveBeenCalled()

    // Second double tap returns to fitted
    act(() => {
      stage.dispatchEvent(pointer('pointerdown', { clientX: 180, clientY: 200 }))
      stage.dispatchEvent(pointer('pointerup', { clientX: 180, clientY: 200 }))
      stage.dispatchEvent(pointer('pointerdown', { clientX: 180, clientY: 200 }))
      stage.dispatchEvent(pointer('pointerup', { clientX: 180, clientY: 200 }))
    })
    expect(img.style.transform).toBe('')
  })

  it('pinches with two pointers to zoom and closes on Escape', () => {
    const onClose = vi.fn()
    act(() => {
      root.render(<CardView cards={cards} current="c1" pictureUrl={() => 'blob:1'} onChange={vi.fn()} onClose={onClose} />)
    })
    const stage = container.querySelector<HTMLElement>('[data-card-stage]')!
    const img = container.querySelector<HTMLImageElement>('img')!

    act(() => {
      stage.dispatchEvent(pointer('pointerdown', { pointerId: 1, clientX: 150, clientY: 200 }))
      stage.dispatchEvent(pointer('pointerdown', { pointerId: 2, clientX: 250, clientY: 200 }))
      stage.dispatchEvent(pointer('pointermove', { pointerId: 2, clientX: 350, clientY: 200 }))
      stage.dispatchEvent(pointer('pointerup', { pointerId: 1, clientX: 150, clientY: 200 }))
      stage.dispatchEvent(pointer('pointerup', { pointerId: 2, clientX: 350, clientY: 200 }))
    })
    expect(img.style.transform).toContain('scale(2)')

    const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
