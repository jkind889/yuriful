import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { STUDIO_THEMES } from '../model/studioThemes.ts'
import { applyStudioThemeToDom, createThemeStore, STUDIO_THEME_KEY } from './themeStore.ts'

/** A page root: only its data attributes matter here. */
const fakeRoot = () => ({ dataset: {} as DOMStringMap }) as HTMLElement

function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial))
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  } as Storage & { items: Map<string, string> }
}

const throwingStorage = () =>
  ({
    getItem: () => {
      throw new Error('denied')
    },
    setItem: () => {
      throw new Error('denied')
    },
  }) as unknown as Storage

describe('applyStudioThemeToDom', () => {
  it('marks the root with a theme other than the default', () => {
    const root = fakeRoot()
    applyStudioThemeToDom('darkroom', root)
    expect(root.dataset.studioTheme).toBe('darkroom')
  })

  it('removes the attribute entirely for the default theme', () => {
    const root = fakeRoot()
    applyStudioThemeToDom('folio', root)
    applyStudioThemeToDom('default', root)
    expect('studioTheme' in root.dataset).toBe(false)
  })

  it('does nothing without a root', () => {
    expect(() => applyStudioThemeToDom('folio', null)).not.toThrow()
  })
})

describe('createThemeStore', () => {
  it('starts on the default theme and leaves the root unmarked', () => {
    const root = fakeRoot()
    const store = createThemeStore(() => memoryStorage(), () => root)
    expect(store.get()).toBe('default')
    expect('studioTheme' in root.dataset).toBe(false)
  })

  it('reads a stored theme', () => {
    const store = createThemeStore(() => memoryStorage({ [STUDIO_THEME_KEY]: 'drafting' }), () => fakeRoot())
    expect(store.get()).toBe('drafting')
  })

  it('reads a stored value that is not a theme as the default', () => {
    const store = createThemeStore(() => memoryStorage({ [STUDIO_THEME_KEY]: '{"id":"folio"}' }), () => fakeRoot())
    expect(store.get()).toBe('default')
  })

  it('reads storage once', () => {
    const storage = memoryStorage({ [STUDIO_THEME_KEY]: 'folio' })
    const getItem = vi.spyOn(storage, 'getItem')
    const store = createThemeStore(() => storage, () => fakeRoot())
    store.get()
    store.get()
    expect(getItem).toHaveBeenCalledTimes(1)
  })

  it('applies, stores and announces a chosen theme', () => {
    const storage = memoryStorage()
    const root = fakeRoot()
    const store = createThemeStore(() => storage, () => root)
    const listener = vi.fn()
    store.subscribe(listener)
    store.set('darkroom')
    expect(store.get()).toBe('darkroom')
    expect(root.dataset.studioTheme).toBe('darkroom')
    expect(storage.items.get(STUDIO_THEME_KEY)).toBe('darkroom')
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('removes the attribute when going back to the default theme, and stores the default', () => {
    const storage = memoryStorage()
    const root = fakeRoot()
    const store = createThemeStore(() => storage, () => root)
    store.set('folio')
    store.set('default')
    expect(store.get()).toBe('default')
    expect('studioTheme' in root.dataset).toBe(false)
    expect(storage.items.get(STUDIO_THEME_KEY)).toBe('default')
  })

  it('does nothing when the theme is already chosen', () => {
    const storage = memoryStorage({ [STUDIO_THEME_KEY]: 'folio' })
    const setItem = vi.spyOn(storage, 'setItem')
    const store = createThemeStore(() => storage, () => fakeRoot())
    const listener = vi.fn()
    store.subscribe(listener)
    store.set('folio')
    expect(setItem).not.toHaveBeenCalled()
    expect(listener).not.toHaveBeenCalled()
  })

  it('normalises an id that is not known to the default theme', () => {
    const root = fakeRoot()
    const store = createThemeStore(() => memoryStorage(), () => root)
    store.set('folio')
    store.set('gone' as never)
    expect(store.get()).toBe('default')
    expect('studioTheme' in root.dataset).toBe(false)
  })

  it('cycles forward and back with wrapping', () => {
    const store = createThemeStore(() => memoryStorage(), () => fakeRoot())
    store.cycle()
    expect(store.get()).toBe('darkroom')
    store.cycle(-1)
    store.cycle(-1)
    expect(store.get()).toBe('folio')
    store.cycle(1)
    expect(store.get()).toBe('default')
  })

  it('keeps working for the session when local storage throws', () => {
    const root = fakeRoot()
    const store = createThemeStore(throwingStorage, () => root)
    const listener = vi.fn()
    store.subscribe(listener)
    expect(store.get()).toBe('default')
    expect(() => store.set('drafting')).not.toThrow()
    expect(store.get()).toBe('drafting')
    expect(root.dataset.studioTheme).toBe('drafting')
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('keeps working when there is no page root', () => {
    const store = createThemeStore(() => memoryStorage(), () => null)
    expect(() => store.set('folio')).not.toThrow()
    expect(store.get()).toBe('folio')
  })

  it('follows another tab without writing back', () => {
    const storage = memoryStorage()
    const root = fakeRoot()
    const store = createThemeStore(() => storage, () => root)
    const setItem = vi.spyOn(storage, 'setItem')
    const listener = vi.fn()
    store.subscribe(listener)
    store.syncFromStorage('nocturne')
    expect(store.get()).toBe('nocturne')
    expect(root.dataset.studioTheme).toBe('nocturne')
    expect(listener).toHaveBeenCalledTimes(1)
    store.syncFromStorage(null)
    expect(store.get()).toBe('default')
    expect('studioTheme' in root.dataset).toBe(false)
    expect(listener).toHaveBeenCalledTimes(2)
    expect(setItem).not.toHaveBeenCalled()
  })

  it('ignores a sync that changes nothing', () => {
    const store = createThemeStore(() => memoryStorage({ [STUDIO_THEME_KEY]: 'folio' }), () => fakeRoot())
    const listener = vi.fn()
    store.subscribe(listener)
    store.syncFromStorage('folio')
    expect(listener).not.toHaveBeenCalled()
  })

  it('stops announcing to a listener that unsubscribed', () => {
    const store = createThemeStore(() => memoryStorage(), () => fakeRoot())
    const listener = vi.fn()
    const stop = store.subscribe(listener)
    stop()
    store.set('folio')
    expect(listener).not.toHaveBeenCalled()
  })
})

describe('the theme set before the first paint (index.html)', () => {
  const html = readFileSync(fileURLToPath(new URL('../../index.html', import.meta.url)), 'utf8')
  const source = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? ''

  /** Runs the page's inline script against a stored value (or a storage that throws). */
  function boot(stored: string | null | Error) {
    const root = fakeRoot()
    const localStorage = {
      getItem: (key: string) => {
        if (stored instanceof Error) throw stored
        return key === STUDIO_THEME_KEY ? stored : null
      },
    }
    new Function('localStorage', 'document', source)(localStorage, { documentElement: root })
    return root.dataset.studioTheme
  }

  it('sits in the head, ahead of the app', () => {
    expect(source).not.toBe('')
    expect(html.indexOf(source)).toBeLessThan(html.indexOf('</head>'))
    expect(html.indexOf(source)).toBeLessThan(html.indexOf('src="/src/main.tsx"'))
  })

  it('marks the page exactly as the store does for every theme', () => {
    for (const { id } of STUDIO_THEMES) {
      const root = fakeRoot()
      applyStudioThemeToDom(id, root)
      expect(boot(id)).toBe(root.dataset.studioTheme)
    }
  })

  it('leaves the page unmarked for no theme, an unknown one, or storage that cannot be read', () => {
    expect(boot(null)).toBeUndefined()
    expect(boot('default')).toBeUndefined()
    expect(boot('sepia')).toBeUndefined()
    expect(boot('light-table')).toBeUndefined()
    expect(boot('Darkroom Pro')).toBeUndefined()
    expect(boot(new Error('blocked'))).toBeUndefined()
  })
})
