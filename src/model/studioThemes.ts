import { DEFAULT_BOARD_STYLE } from './appearance.ts'
import type { BoardStyle } from './appearance.ts'

export type StudioThemeId = 'default' | 'light-table' | 'darkroom' | 'drafting' | 'folio'

/** The look of the app around a board: its chrome, its accent and, where a board keeps the default appearance, its canvas. */
export interface StudioTheme {
  readonly id: StudioThemeId
  readonly name: string
  /** Canvas background, chrome surface and accent, as shown in the switcher. */
  readonly swatches: readonly [string, string, string]
  /** The canvas of a board that keeps the default appearance. */
  readonly canvas: Readonly<BoardStyle>
  readonly accent: string
  readonly selectionFill: string
  readonly wireColor: string
  readonly wireHoverColor: string
  readonly wireHalo: string
  readonly portStroke: string
  readonly frameOutline: string
  readonly frameLabel: string
}

export const DEFAULT_STUDIO_THEME_ID: StudioThemeId = 'default'

const THEMES: StudioTheme[] = [
  {
    id: 'default',
    name: 'Current',
    swatches: ['#f1f3f8', '#ffffff', '#6c7bf2'],
    canvas: DEFAULT_BOARD_STYLE,
    accent: '#6c7bf2',
    selectionFill: 'rgba(108, 123, 242, 0.08)',
    wireColor: '#5c667a',
    wireHoverColor: '#3d475c',
    wireHalo: 'rgba(108, 123, 242, 0.18)',
    portStroke: '#9aa3b5',
    frameOutline: '#c2c8d6',
    frameLabel: '#667086',
  },
  {
    id: 'light-table',
    name: 'Light Table',
    swatches: ['#eaecef', '#f8f9fa', '#1f4e8c'],
    canvas: { background: '#eaecef', pattern: 'dots', patternColor: '#cdd3dc' },
    accent: '#1f4e8c',
    selectionFill: 'rgba(31, 78, 140, 0.09)',
    wireColor: '#5b6575',
    wireHoverColor: '#293342',
    wireHalo: 'rgba(31, 78, 140, 0.18)',
    portStroke: '#909ba9',
    frameOutline: '#c5ccd7',
    frameLabel: '#5c6573',
  },
  {
    id: 'darkroom',
    name: 'Darkroom',
    swatches: ['#171a1e', '#20242a', '#d9a441'],
    canvas: { background: '#171a1e', pattern: 'dots', patternColor: '#2d333c' },
    accent: '#d9a441',
    selectionFill: 'rgba(217, 164, 65, 0.14)',
    wireColor: '#8e98a6',
    wireHoverColor: '#d2dae6',
    wireHalo: 'rgba(217, 164, 65, 0.24)',
    portStroke: '#636d7c',
    frameOutline: '#3c434f',
    frameLabel: '#b4becd',
  },
  {
    id: 'drafting',
    name: 'Drafting',
    swatches: ['#e7ece8', '#f6f8f6', '#1d6b5a'],
    canvas: { background: '#e7ece8', pattern: 'grid', patternColor: '#d1dbd4' },
    accent: '#1d6b5a',
    selectionFill: 'rgba(29, 107, 90, 0.09)',
    wireColor: '#51635a',
    wireHoverColor: '#23332b',
    wireHalo: 'rgba(29, 107, 90, 0.18)',
    portStroke: '#879c91',
    frameOutline: '#b8c7be',
    frameLabel: '#55665d',
  },
  {
    id: 'folio',
    name: 'Folio',
    swatches: ['#eceae5', '#faf9f7', '#8a2846'],
    canvas: { background: '#eceae5', pattern: 'dots', patternColor: '#cec9bf' },
    accent: '#8a2846',
    selectionFill: 'rgba(138, 40, 70, 0.09)',
    wireColor: '#6b645c',
    wireHoverColor: '#36312b',
    wireHalo: 'rgba(138, 40, 70, 0.18)',
    portStroke: '#a49c92',
    frameOutline: '#cec9bf',
    frameLabel: '#6b655d',
  },
]

export const STUDIO_THEMES: readonly StudioTheme[] = Object.freeze(
  THEMES.map((theme): StudioTheme => Object.freeze({ ...theme, swatches: Object.freeze(theme.swatches), canvas: Object.freeze(theme.canvas) })),
)

const byId = new Map(STUDIO_THEMES.map((theme) => [theme.id, theme]))

/** Anything that is not a known theme id is the default theme. */
export function parseStudioThemeId(raw: unknown): StudioThemeId {
  return typeof raw === 'string' && byId.has(raw as StudioThemeId) ? (raw as StudioThemeId) : DEFAULT_STUDIO_THEME_ID
}

export function studioThemeById(id: StudioThemeId): StudioTheme {
  return byId.get(parseStudioThemeId(id))!
}

/** The theme `step` places along the list, wrapping at both ends. */
export function nextStudioThemeId(id: StudioThemeId, step: 1 | -1 = 1): StudioThemeId {
  const at = STUDIO_THEMES.findIndex((theme) => theme.id === parseStudioThemeId(id))
  const n = STUDIO_THEMES.length
  return STUDIO_THEMES[(at + step + n) % n]?.id ?? DEFAULT_STUDIO_THEME_ID
}

const channel = (byte: number) => {
  const c = byte / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

/** A `#rrggbb` colour dark enough that light ink and lines read best on it. Anything else is light. */
export function isDarkHexColor(hex: string): boolean {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex)
  if (!m) return false
  const [r, g, b] = [m[1], m[2], m[3]].map((part) => channel(parseInt(part!, 16)))
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! < 0.28
}

/** Frame outlines and names on a dark backdrop, whichever theme shows it. */
const FRAME_ON_DARK = { outline: '#3c434f', label: '#b4becd' } as const
/** Darkroom's frames over a board that keeps a light backdrop of its own. */
const DARKROOM_FRAME_ON_LIGHT = { outline: '#b8c0cf', label: '#555f70' } as const

/** The colours frame outlines and names are drawn in over the backdrop actually on screen. */
export function frameColorsFor(theme: StudioTheme, canvasDark: boolean): { outline: string; label: string } {
  if (canvasDark) return FRAME_ON_DARK
  if (theme.id === 'darkroom') return DARKROOM_FRAME_ON_LIGHT
  return { outline: theme.frameOutline, label: theme.frameLabel }
}
