import {
  DEFAULT_STUDIO_COLOR_MODE,
  DEFAULT_STUDIO_THEME_ID,
  isDarkStudioTheme,
  isLegacyStudioFace,
  nextStudioThemeId,
  parseStudioColorMode,
  parseStudioThemeId,
  resolveStudioThemeId,
  studioThemeById,
} from '../model/studioThemes.ts'
import type { ResolvedStudioThemeId, StudioColorMode, StudioThemeId } from '../model/studioThemes.ts'

export const STUDIO_THEME_KEY = 'yuriful.studioTheme.v1'
export const STUDIO_MODE_KEY = 'yuriful.studioMode.v1'

/** The theme chosen on this device, and the look it gives right now. */
export interface StudioThemeSnapshot {
  readonly id: StudioThemeId
  readonly mode: StudioColorMode
  /** Whether the system prefers a dark appearance. */
  readonly systemDark: boolean
  readonly resolved: ResolvedStudioThemeId
}

/** The system's light or dark preference, and word when it changes. */
export interface SystemDarkMedia {
  readonly matches: boolean
  subscribe(onChange: () => void): () => void
}

/** `prefers-color-scheme: dark` in a browser; nothing elsewhere. */
export function systemDarkMedia(): SystemDarkMedia | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null
  const query = window.matchMedia('(prefers-color-scheme: dark)')
  return {
    get matches() {
      return query.matches
    },
    subscribe(onChange) {
      query.addEventListener('change', onChange)
      return () => query.removeEventListener('change', onChange)
    },
  }
}

/** The default theme leaves the page exactly as it is without themes: no attribute at all. */
export function applyStudioThemeToDom(resolved: ResolvedStudioThemeId, root: HTMLElement | null = typeof document === 'undefined' ? null : document.documentElement) {
  if (!root) return
  if (resolved === 'default') delete root.dataset.studioTheme
  else root.dataset.studioTheme = resolved
}

/**
 * The choice and mode kept in storage. A theme stored as one of Studio's faces before Studio existed,
 * with no mode stored beside it, is Studio fixed to that face.
 */
export function readStoredStudioTheme(themeRaw: unknown, modeRaw: unknown): { id: StudioThemeId; mode: StudioColorMode } {
  if (isLegacyStudioFace(themeRaw) && parseStudioColorMode(modeRaw) !== modeRaw) {
    return { id: 'studio', mode: themeRaw === 'nocturne' ? 'dark' : 'light' }
  }
  return { id: parseStudioThemeId(themeRaw), mode: parseStudioColorMode(modeRaw) }
}

export function createThemeStore(
  storage = () => window.localStorage,
  root = (): HTMLElement | null => (typeof document === 'undefined' ? null : document.documentElement),
  media = systemDarkMedia,
) {
  const listeners = new Set<() => void>()
  let snapshot: StudioThemeSnapshot | undefined
  let system: SystemDarkMedia | null = null

  const notify = () => {
    for (const listener of listeners) listener()
  }
  /** Replaces the snapshot only when something in it changed, and says whether it did. */
  const commit = (id: StudioThemeId, mode: StudioColorMode, systemDark: boolean): boolean => {
    const resolved = resolveStudioThemeId(id, mode, systemDark)
    const now = get()
    if (now.id === id && now.mode === mode && now.systemDark === systemDark && now.resolved === resolved) return false
    snapshot = Object.freeze({ id, mode, systemDark, resolved })
    applyStudioThemeToDom(resolved, root())
    return true
  }
  const persist = () => {
    const { id, mode } = get()
    try {
      storage().setItem(STUDIO_THEME_KEY, id)
      storage().setItem(STUDIO_MODE_KEY, mode)
    } catch {
      // The theme still applies for this session when local storage is unavailable.
    }
  }
  const onSystemChange = () => {
    const now = get()
    if (commit(now.id, now.mode, !!system?.matches)) notify()
  }

  function get(): StudioThemeSnapshot {
    if (snapshot === undefined) {
      let stored: { id: StudioThemeId; mode: StudioColorMode }
      try {
        const s = storage()
        stored = readStoredStudioTheme(s.getItem(STUDIO_THEME_KEY), s.getItem(STUDIO_MODE_KEY))
      } catch {
        stored = { id: DEFAULT_STUDIO_THEME_ID, mode: DEFAULT_STUDIO_COLOR_MODE }
      }
      let systemDark = false
      try {
        system = media()
        systemDark = !!system?.matches
        system?.subscribe(onSystemChange)
      } catch {
        system = null
      }
      snapshot = Object.freeze({ ...stored, systemDark, resolved: resolveStudioThemeId(stored.id, stored.mode, systemDark) })
    }
    return snapshot
  }

  const setMode = (mode: StudioColorMode) => {
    if (!commit('studio', parseStudioColorMode(mode), get().systemDark)) return
    persist()
    notify()
  }
  const set = (id: StudioThemeId) => {
    const now = get()
    if (!commit(parseStudioThemeId(id), now.mode, now.systemDark)) return
    persist()
    notify()
  }

  return {
    get,
    set,
    setMode,
    /** Studio, in whichever of its faces is not on screen now. */
    toggleLightDark() {
      setMode(isDarkStudioTheme(studioThemeById(get().resolved)) ? 'light' : 'dark')
    },
    cycle(step: 1 | -1 = 1) {
      set(nextStudioThemeId(get().id, step))
    },
    /** Another tab chose a theme or mode: follow it without writing it back. */
    syncFromStorage(themeRaw: string | null, modeRaw: string | null) {
      const { id, mode } = readStoredStudioTheme(themeRaw, modeRaw)
      if (commit(id, mode, get().systemDark)) notify()
    },
    subscribe(listener: () => void) {
      get()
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
    // A null key: another tab cleared local storage, so nothing is stored now.
    if (e.key !== STUDIO_THEME_KEY && e.key !== STUDIO_MODE_KEY && e.key !== null) return
    try {
      studioTheme.syncFromStorage(window.localStorage.getItem(STUDIO_THEME_KEY), window.localStorage.getItem(STUDIO_MODE_KEY))
    } catch {
      studioTheme.syncFromStorage(null, null)
    }
  })
}
