import { describe, expect, it } from 'vitest'
import { DEFAULT_BOARD_STYLE } from './appearance.ts'
import { DEFAULT_STUDIO_THEME_ID, frameColorsFor, isDarkHexColor, isDarkStudioTheme, nextStudioThemeId, parseStudioThemeId, STUDIO_THEMES, studioThemeById } from './studioThemes.ts'
import type { StudioThemeId } from './studioThemes.ts'

const HEX = /^#[0-9a-f]{6}$/
const ids = STUDIO_THEMES.map((theme) => theme.id)

describe('STUDIO_THEMES', () => {
  it('lists the six themes in order, each once', () => {
    expect(ids).toEqual(['default', 'darkroom', 'nocturne', 'studio-dock', 'drafting', 'folio'])
    expect(new Set(ids).size).toBe(ids.length)
    expect(STUDIO_THEMES.map((theme) => theme.name)).toEqual(['Current', 'Darkroom Pro', 'Nocturne', 'Studio Dock', 'Drafting', 'Folio'])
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

  it('gives each theme its own canvas, chrome surface and accent', () => {
    const looks = Object.fromEntries(STUDIO_THEMES.map((theme) => [theme.id, { canvas: theme.canvas, swatches: theme.swatches, accent: theme.accent }]))
    expect(looks).toEqual({
      default: { canvas: DEFAULT_BOARD_STYLE, swatches: ['#f1f3f8', '#ffffff', '#6c7bf2'], accent: '#6c7bf2' },
      darkroom: { canvas: { background: '#14171b', pattern: 'dots', patternColor: '#2a3038' }, swatches: ['#14171b', '#1e2228', '#d9a441'], accent: '#d9a441' },
      nocturne: { canvas: { background: '#13161a', pattern: 'dots', patternColor: '#262c35' }, swatches: ['#13161a', '#232830', '#e2b055'], accent: '#e2b055' },
      'studio-dock': { canvas: { background: '#eceef2', pattern: 'dots', patternColor: '#cfd5df' }, swatches: ['#eceef2', '#ffffff', '#1e4db7'], accent: '#1e4db7' },
      drafting: { canvas: { background: '#e4ebe6', pattern: 'grid', patternColor: '#cdd9d1' }, swatches: ['#e4ebe6', '#f5f8f6', '#145244'], accent: '#145244' },
      folio: { canvas: { background: '#eae7e0', pattern: 'dots', patternColor: '#ccc6ba' }, swatches: ['#eae7e0', '#faf9f6', '#8a2846'], accent: '#8a2846' },
    })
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

  it.each([null, undefined, '', 'Darkroom', 'Darkroom Pro', 'dark-room', 'light-table', 'studio dock', ' folio', 'folio ', 'constructor', '__proto__', 3, true, {}, ['folio']])(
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
    expect(nextStudioThemeId('default')).toBe('darkroom')
    expect(nextStudioThemeId('darkroom', 1)).toBe('nocturne')
    expect(nextStudioThemeId('nocturne', 1)).toBe('studio-dock')
    expect(nextStudioThemeId('studio-dock', 1)).toBe('drafting')
    expect(nextStudioThemeId('drafting', 1)).toBe('folio')
    expect(nextStudioThemeId('folio', 1)).toBe('default')
  })

  it('steps backward and wraps to the last', () => {
    expect(nextStudioThemeId('default', -1)).toBe('folio')
    expect(nextStudioThemeId('folio', -1)).toBe('drafting')
    expect(nextStudioThemeId('darkroom', -1)).toBe('default')
    expect(nextStudioThemeId('drafting', -1)).toBe('studio-dock')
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
    expect(nextStudioThemeId('gone' as StudioThemeId)).toBe('darkroom')
  })
})

describe('isDarkHexColor', () => {
  it('calls Darkroom Pro, Nocturne and other dark backdrops dark', () => {
    expect(isDarkHexColor('#14171b')).toBe(true)
    expect(isDarkHexColor('#13161a')).toBe(true)
    expect(isDarkHexColor('#000000')).toBe(true)
    expect(isDarkHexColor('#20242A')).toBe(true)
  })

  it('calls the light backdrops light', () => {
    for (const hex of ['#f1f3f8', '#f3e9d6', '#e9f2fa', '#eceef2', '#e4ebe6', '#eae7e0', '#ffffff']) expect(isDarkHexColor(hex)).toBe(false)
  })

  it('calls every theme canvas by what it looks like', () => {
    const dark = STUDIO_THEMES.filter((theme) => isDarkHexColor(theme.canvas.background)).map((theme) => theme.id)
    expect(dark).toEqual(['darkroom', 'nocturne'])
    for (const theme of STUDIO_THEMES) expect(isDarkStudioTheme(theme)).toBe(dark.includes(theme.id))
  })

  it('treats anything that is not #rrggbb as light', () => {
    for (const raw of ['', '#000', '000000', '#12345g', 'black', '#0000000', 'rgb(0, 0, 0)']) expect(isDarkHexColor(raw)).toBe(false)
  })
})

describe('frameColorsFor', () => {
  const theme = (id: StudioThemeId) => studioThemeById(id)
  const own = (id: StudioThemeId) => ({ outline: theme(id).frameOutline, label: theme(id).frameLabel })
  const LIGHT = ['default', 'studio-dock', 'drafting', 'folio'] as const
  const DARK = ['darkroom', 'nocturne'] as const

  it('keeps each light theme its own frame colours over a light backdrop', () => {
    expect(frameColorsFor(theme('default'), false)).toEqual({ outline: '#c2c8d6', label: '#667086' })
    for (const id of LIGHT) expect(frameColorsFor(theme(id), false)).toEqual(own(id))
  })

  it('draws a light theme’s frames for a dark backdrop over a board’s own dark backdrop', () => {
    for (const id of LIGHT) expect(frameColorsFor(theme(id), true)).toEqual({ outline: '#3c434f', label: '#b4becd' })
  })

  it('keeps each dark theme its own frame colours over a dark backdrop', () => {
    for (const id of DARK) expect(frameColorsFor(theme(id), true)).toEqual(own(id))
    expect(own('darkroom')).toEqual({ outline: '#3c434f', label: '#b4becd' })
    expect(own('nocturne')).toEqual({ outline: '#3a414d', label: '#b8c2d0' })
  })

  it('gives Darkroom Pro and Nocturne readable dark frames over a board’s own light backdrop', () => {
    for (const id of DARK) expect(frameColorsFor(theme(id), false)).toEqual({ outline: '#b8c0cf', label: '#555f70' })
  })

  it('covers every theme in one of the two groups', () => {
    expect([...LIGHT, ...DARK].sort()).toEqual([...ids].sort())
  })
})
