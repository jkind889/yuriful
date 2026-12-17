import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { applyStudioThemeToDom, createThemeStore, STUDIO_MODE_KEY, STUDIO_THEME_KEY } from './themeStore.ts'

function fakeEnv(initial: Record<string, string> = {}, systemDark = false) {
  const data = new Map(Object.entries(initial))
  const dataset: Record<string, string | undefined> = {}
  const listeners = new Set<(dark: boolean) => void>()
  let dark = systemDark
  const storage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v) },
  }
  const root = { dataset } as unknown as HTMLElement
  const media = () => ({
    get matches() { return dark },
    subscribe(fn: (next: boolean) => void) {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
  })
  const setSystemDark = (next: boolean) => {
    dark = next
    for (const fn of listeners) fn(next)
  }
  return { data, dataset, root, setSystemDark, store: createThemeStore(() => storage as unknown as Storage, () => root, media) }
}

describe('themeStore', () => {
  it('follows system preference live in Studio Auto and supports manual Light/Dark toggle', () => {
    const env = fakeEnv({}, false)
    expect(env.store.get().resolved).toBe('studio-dock')
    env.setSystemDark(true)
    expect(env.store.get().resolved).toBe('nocturne')
    expect(env.dataset.studioTheme).toBe('nocturne')

    env.store.toggleLightDark()
    expect(env.store.get()).toMatchObject({ id: 'studio', mode: 'light', resolved: 'studio-dock' })
    expect(env.data.get(STUDIO_MODE_KEY)).toBe('light')
    expect(env.data.get(STUDIO_THEME_KEY)).toBe('studio')
  })

  it('removes data-studio-theme on Current and degrades cleanly when storage throws', () => {
    const dataset: Record<string, string | undefined> = { studioTheme: 'nocturne' }
    applyStudioThemeToDom('default', { dataset } as unknown as HTMLElement)
    expect('studioTheme' in dataset).toBe(false)

    const throwing = createThemeStore(
      () => { throw new Error('blocked') },
      () => ({ dataset: {} }) as unknown as HTMLElement,
      () => ({ matches: true, subscribe: () => () => {} }),
    )
    expect(throwing.get().resolved).toBe('nocturne')
    throwing.setMode('light')
    expect(throwing.get().resolved).toBe('studio-dock')
  })

  it('index.html pre-paint boot script resolves Studio against system dark/light without flash', () => {
    const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8')
    const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1]
    expect(script).toBeTruthy()
    const run = (stored: Record<string, string>, dark: boolean) => {
      const dataset: Record<string, string> = {}
      const fn = new Function('localStorage', 'matchMedia', 'document', script!)
      fn(
        { getItem: (k: string) => stored[k] ?? null },
        () => ({ matches: dark }),
        { documentElement: { dataset } },
      )
      return dataset.studioTheme
    }
    expect(run({}, false)).toBe('studio-dock')
    expect(run({}, true)).toBe('nocturne')
    expect(run({ [STUDIO_THEME_KEY]: 'default' }, true)).toBeUndefined()
    expect(run({ [STUDIO_THEME_KEY]: 'studio', [STUDIO_MODE_KEY]: 'dark' }, false)).toBe('nocturne')
  })
})
