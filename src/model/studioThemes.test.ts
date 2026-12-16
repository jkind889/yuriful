import { describe, expect, it } from 'vitest'
import { DEFAULT_BOARD_STYLE } from './appearance.ts'
import {
  frameColorsFor,
  isDarkHexColor,
  isHorizontalDockTheme,
  nextStudioThemeId,
  parseStudioColorMode,
  parseStudioThemeId,
  resolveStudioThemeId,
  studioThemeById,
} from './studioThemes.ts'

describe('studioThemes', () => {
  it('resolves Studio against system preference and explicit light/dark modes', () => {
    expect(resolveStudioThemeId('studio', 'system', false)).toBe('studio-dock')
    expect(resolveStudioThemeId('studio', 'system', true)).toBe('nocturne')
    expect(resolveStudioThemeId('studio', 'light', true)).toBe('studio-dock')
    expect(resolveStudioThemeId('studio', 'dark', false)).toBe('nocturne')
    expect(resolveStudioThemeId('drafting', 'dark', true)).toBe('drafting')
    expect(resolveStudioThemeId('default', 'dark', true)).toBe('default')
  })

  it('parses theme ids and modes safely, migrating legacy ids to Studio', () => {
    expect(parseStudioThemeId('studio-dock')).toBe('studio')
    expect(parseStudioThemeId('nocturne')).toBe('studio')
    expect(parseStudioThemeId('unknown')).toBe('studio')
    expect(parseStudioThemeId('default')).toBe('default')
    expect(parseStudioColorMode('dark')).toBe('dark')
    expect(parseStudioColorMode('bogus')).toBe('system')
  })

  it('keeps Current baseline backdrop intact and marks horizontal docks accurately', () => {
    expect(studioThemeById('default').canvas).toBe(DEFAULT_BOARD_STYLE)
    expect(isHorizontalDockTheme('studio-dock')).toBe(true)
    expect(isHorizontalDockTheme('nocturne')).toBe(true)
    expect(isHorizontalDockTheme('darkroom')).toBe(false)
    expect(nextStudioThemeId('default', 1)).toBe('studio')
  })

  it('picks readable frame label contrast for dark and light backdrops', () => {
    expect(isDarkHexColor('#13161a')).toBe(true)
    expect(isDarkHexColor('#eceef2')).toBe(false)
    const darkOnLight = frameColorsFor(studioThemeById('nocturne'), false)
    const darkOnDark = frameColorsFor(studioThemeById('nocturne'), true)
    expect(isDarkHexColor(darkOnLight.label)).toBe(true)
    expect(isDarkHexColor(darkOnDark.label)).toBe(false)
  })
})
