// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, it, vi } from 'vitest'
import { Editor } from '../editor/Editor.ts'
import { settleFocusedField } from '../editor/settleOnLeave.ts'
import { FakeAssets, FakeCardMeasurer, SpyStore, stubTextLayout } from '../editor/testing/fakes.ts'
import { Overlays } from './Overlays.tsx'

vi.mock('fabric', () => import('../editor/testing/fakeFabric.ts'))

let editor: Editor
const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
const input = (id: string) => document.querySelector<HTMLInputElement>(`input[data-testid="${id}"]`)!
const selected = () => editor.getState().selection!.video!

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  const restore = stubTextLayout()
  const host = document.createElement('div')
  const chrome = document.createElement('div')
  document.body.append(host, chrome)
  host.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 800)
  const root = createRoot(chrome)
  const store = new SpyStore(null)
  store.holdLoad = false
  const assets = new FakeAssets()
  const load = assets.load.bind(assets)
  vi.spyOn(assets, 'load').mockImplementation(async (asset) => Object.assign(await load(asset), { src: 'blob:' + asset.id }))
  editor = new Editor(host, store, assets, undefined, {
    measurer: new FakeCardMeasurer(),
    probeVideo: async () => ({
      sourceWidth: 1920, sourceHeight: 1080, durationSec: 12, posterTimeSec: 0, keyframes: [],
      poster: { id: 'poster', name: 'poster.webp', type: 'image/webp', bytes: new ArrayBuffer(1) },
    }),
  })
  await editor.init()
  await editor.addImageFiles([new File(['clip'], 'shot.webm', { type: 'video/webm' })])
  act(() => root.render(<Overlays editor={editor} />))
  return () => {
    act(() => root.unmount())
    editor.dispose()
    host.remove()
    chrome.remove()
    restore()
  }
})

it('keeps hover on the bar, seeks inside the trim, and separates live sound from saved sound', () => {
  const hover = vi.spyOn(editor, 'setVideoOverlayHover')
  act(() => editor.setVideoTrim({ start: 2, end: 8 }))
  act(() => { byId('video-controls').dispatchEvent(new PointerEvent('pointerover', { bubbles: true })) })
  expect(hover).toHaveBeenLastCalledWith(true)
  const scrub = input('video-scrub')
  expect([scrub.min, scrub.max, scrub.step]).toEqual(['2', '8', '0.05'])
  act(() => {
    // Write as the browser does, bypassing React's own value tracker.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(scrub, '4.5')
    scrub.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(byId('video-time').textContent).toBe('0:04 / 0:12')
  act(() => byId('video-mute-btn').click())
  expect(byId('video-mute-btn').getAttribute('aria-label')).toBe('Mute video')
  expect(selected().muted).toBe(true)
  act(() => byId('inspector-video-mute').click())
  expect(selected().muted).toBe(false)
  act(() => editor.undo())
  expect(selected().muted).toBe(true)
  act(() => editor.deleteSelection())
  expect(hover).toHaveBeenLastCalledWith(false)
})

it('settles each trim field once and preserves the opposite edge, including on a press outside', () => {
  const start = input('video-trim-start')
  start.focus()
  start.value = '2.25'
  act(() => settleFocusedField())
  const end = input('video-trim-end')
  end.focus()
  end.value = '6'
  act(() => { end.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  expect(end.value).toBe('12')
  expect(selected().trimEndSec).toBeUndefined()
  end.focus()
  end.value = '8'
  act(() => { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })) })
  expect(selected()).toMatchObject({ trimStartSec: 2.25, trimEndSec: 8 })
  act(() => editor.seekVideo(selected().id, 4))
  act(() => byId('video-trim-set-in').click())
  expect(selected()).toMatchObject({ trimStartSec: 4, trimEndSec: 8 })
  act(() => editor.undo())
  expect(input('video-trim-start').value).toBe('2.25')
  const out = input('video-trim-end')
  out.focus()
  out.value = '7.5'
  act(() => { out.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  expect(selected()).toMatchObject({ trimStartSec: 2.25, trimEndSec: 7.5 })
  act(() => editor.setSelectionLocked(true))
  for (const id of ['inspector-video-mute', 'inspector-video-loop', 'video-set-poster', 'video-trim-start', 'video-trim-end', 'video-trim-set-in', 'video-trim-set-out', 'video-trim-clear']) {
    expect(byId(id).matches(':disabled'), id).toBe(true)
  }
  act(() => editor.setSelectionLocked(false))
  act(() => byId('video-trim-clear').click())
  expect(byId('video-trim-clear')).toBeNull()
})

it('shows a poster even on a video-only board and restricts Replace to images until cancelled', async () => {
  expect(byId('layer-video-badge').parentElement!.querySelector('img')?.src).toBe('blob:poster')
  expect(document.querySelector('.inspector')!.textContent).toContain('Add caption')
  expect(document.querySelector('.inspector')!.textContent).not.toContain('Replace image')
  const picker = input('image-input')
  expect(picker.accept).toBe('image/*,video/mp4,video/webm')
  await act(async () => { await editor.addImageFiles([new File(['image'], 'still.png', { type: 'image/png' })]) })
  const replace = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Replace image')!
  act(() => replace.click())
  expect(picker.accept).toBe('image/*')
  picker.dispatchEvent(new Event('cancel'))
  expect(picker.accept).toBe('image/*,video/mp4,video/webm')
})
