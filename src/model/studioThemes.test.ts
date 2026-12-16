import { describe, expect, it } from 'vitest'
import { DEFAULT_BOARD_STYLE } from './appearance.ts'
import { DEFAULT_STUDIO_THEME_ID, nextStudioThemeId, parseStudioThemeId, STUDIO_THEMES, studioThemeById } from './studioThemes.ts'
import type { StudioThemeId } from './studioThemes.ts'

const HEX = /^#[0-9a-f]{6}$/
const ids = STUDIO_THEMES.map((theme) => theme.id)

describe('STUDIO_THEMES', () => {
  it('lists the five themes in order, each once', () => {
    expect(ids).toEqual(['default', 'light-table', 'darkroom', 'drafting', 'folio'])
    expect(new Set(ids).size).toBe(ids.length)
    expect(STUDIO_THEMES.map((theme) => theme.name)).toEqual(['Current', 'Light Table', 'Darkroom', 'Drafting', 'Folio'])
  })

  it('keeps the default theme identical to the app without themes', () => {
    const theme = studioThemeById('default')
    expect(DEFAULT_STUDIO_THEME_ID).toBe('default')
    expect(theme.canvas).toBe(DEFAULT_BOARD_STYLE)
    // The editor's own constants (objects.ts ACCENT, Editor's selection fill, wireLayer's colours).
    expect(theme.accent).toBe('#6c7bf2')
    expect(theme.selectionFill).toBe('rgba(108, 123, 242, 0.08)')
    expect(theme.wireColor).toBe('#5c667a')
    expect(theme.wireHoverColor).toBe('#3d475c')
    expect(theme.wireHalo).toBe('rgba(108, 123, 242, 0.18)')
    expect(theme.portStroke).toBe('#9aa3b5')
  })

  it('gives every theme a valid canvas and swatches that match it', () => {
    for (const theme of STUDIO_THEMES) {
      expect(theme.swatches).toHaveLength(3)
      for (const hex of theme.swatches) expect(hex).toMatch(HEX)
      expect(theme.swatches[0]).toBe(theme.canvas.background)
      expect(theme.swatches[2]).toBe(theme.accent)
      expect(theme.canvas.background).toMatch(HEX)
      expect(theme.canvas.patternColor).toMatch(HEX)
      expect(['dots', 'grid', 'none']).toContain(theme.canvas.pattern)
    }
  })

  it('cannot be changed at run time', () => {
    expect(Object.isFrozen(STUDIO_THEMES)).toBe(true)
    for (const theme of STUDIO_THEMES) {
      expect(Object.isFrozen(theme)).toBe(true)
      expect(Object.isFrozen(theme.canvas)).toBe(true)
      expect(Object.isFrozen(theme.swatches)).toBe(true)
    }
  })
})

describe('parseStudioThemeId', () => {
  it('keeps every known id', () => {
    for (const id of ids) expect(parseStudioThemeId(id)).toBe(id)
  })

  it.each([null, undefined, '', 'Darkroom', 'dark-room', ' folio', 'folio ', 'constructor', '__proto__', 3, true, {}, ['folio']])(
    'reads %j as the default theme',
    (raw) => {
      expect(parseStudioThemeId(raw)).toBe('default')
    },
  )
})

describe('studioThemeById', () => {
  it('returns the theme of each id', () => {
    for (const theme of STUDIO_THEMES) expect(studioThemeById(theme.id)).toBe(theme)
  })

  it('falls back to the default theme for an id that is not known', () => {
    expect(studioThemeById('gone' as StudioThemeId)).toBe(STUDIO_THEMES[0])
  })
})

describe('nextStudioThemeId', () => {
  it('steps forward through the list and wraps to the first', () => {
    expect(nextStudioThemeId('default')).toBe('light-table')
    expect(nextStudioThemeId('light-table', 1)).toBe('darkroom')
    expect(nextStudioThemeId('drafting', 1)).toBe('folio')
    expect(nextStudioThemeId('folio', 1)).toBe('default')
  })

  it('steps backward and wraps to the last', () => {
    expect(nextStudioThemeId('default', -1)).toBe('folio')
    expect(nextStudioThemeId('folio', -1)).toBe('drafting')
    expect(nextStudioThemeId('light-table', -1)).toBe('default')
  })

  it('visits every theme once in a full cycle either way', () => {
    for (const step of [1, -1] as const) {
      const seen: StudioThemeId[] = []
      let id: StudioThemeId = 'default'
      for (let i = 0; i < ids.length; i++) {
        seen.push(id)
        id = nextStudioThemeId(id, step)
      }
      expect(id).toBe('default')
      expect(new Set(seen).size).toBe(ids.length)
    }
  })

  it('steps from the default theme for an id that is not known', () => {
    expect(nextStudioThemeId('gone' as StudioThemeId)).toBe('light-table')
  })
})
