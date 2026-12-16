import { DEFAULT_STUDIO_THEME_ID, nextStudioThemeId, parseStudioThemeId } from '../model/studioThemes.ts'
import type { StudioThemeId } from '../model/studioThemes.ts'

export const STUDIO_THEME_KEY = 'yuriful.studioTheme.v1'

/** The default theme leaves the page exactly as it is without themes: no attribute at all. */
export function applyStudioThemeToDom(id: StudioThemeId, root: HTMLElement | null = typeof document === 'undefined' ? null : document.documentElement) {
  if (!root) return
  if (id === DEFAULT_STUDIO_THEME_ID) delete root.dataset.studioTheme
  else root.dataset.studioTheme = id
}

export function createThemeStore(
  storage = () => window.localStorage,
  root = (): HTMLElement | null => (typeof document === 'undefined' ? null : document.documentElement),
) {
  const listeners = new Set<() => void>()
  let current: StudioThemeId | undefined
  const notify = () => {
    for (const listener of listeners) listener()
  }
  const get = (): StudioThemeId => {
    if (current === undefined) {
      try {
        current = parseStudioThemeId(storage().getItem(STUDIO_THEME_KEY))
      } catch {
        current = DEFAULT_STUDIO_THEME_ID
      }
    }
    return current
  }
  const set = (id: StudioThemeId) => {
    const next = parseStudioThemeId(id)
    if (next === get()) return
    current = next
    applyStudioThemeToDom(next, root())
    try {
      storage().setItem(STUDIO_THEME_KEY, next)
    } catch {
      // The theme still applies for this session when local storage is unavailable.
    }
    notify()
  }
  return {
    get,
    set,
    cycle(step: 1 | -1 = 1) {
      set(nextStudioThemeId(get(), step))
    },
    /** Another tab chose a theme: follow it without writing it back. */
    syncFromStorage(raw: string | null) {
      const next = parseStudioThemeId(raw)
      if (next === get()) return
      current = next
      applyStudioThemeToDom(next, root())
      notify()
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

export const studioTheme = createThemeStore()

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    // A null key: another tab cleared local storage, so the default theme is stored now.
    if (e.key === STUDIO_THEME_KEY || e.key === null) studioTheme.syncFromStorage(e.key === null ? null : e.newValue)
  })
}
