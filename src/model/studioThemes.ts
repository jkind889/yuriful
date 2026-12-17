import { DEFAULT_BOARD_STYLE } from './appearance.ts'
import type { BoardStyle } from './appearance.ts'

/** A choice in the Theme switcher. Studio is one choice with a light face and a dark face. */
export type StudioThemeId = 'studio' | 'darkroom' | 'drafting' | 'folio' | 'default'
/** How Studio picks its face: the system's preference, or always light or dark. */
export type StudioColorMode = 'system' | 'light' | 'dark'
/** The look actually on screen: Studio's light face (`studio-dock`) or dark face (`nocturne`), or another theme. */
export type ResolvedStudioThemeId = 'studio-dock' | 'nocturne' | 'darkroom' | 'drafting' | 'folio' | 'default'

/** The look of the app around a board: its chrome, its accent and, where a board keeps the default appearance, its canvas. */
export interface StudioTheme {
  readonly id: ResolvedStudioThemeId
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

export const DEFAULT_STUDIO_THEME_ID: StudioThemeId = 'studio'
export const DEFAULT_STUDIO_COLOR_MODE: StudioColorMode = 'system'

const THEMES: StudioTheme[] = [
  {
    id: 'studio-dock',
    name: 'Studio Light',
    swatches: ['#eceef2', '#ffffff', '#1e4db7'],
    canvas: { background: '#eceef2', pattern: 'dots', patternColor: '#cfd5df' },
    accent: '#1e4db7',
    selectionFill: 'rgba(30, 77, 183, 0.09)',
    wireColor: '#5a6475',
    wireHoverColor: '#242f40',
    wireHalo: 'rgba(30, 77, 183, 0.18)',
    portStroke: '#8d98a8',
    frameOutline: '#c6cdd9',
    frameLabel: '#596373',
  },
  {
    id: 'nocturne',
    name: 'Studio Dark',
    swatches: ['#13161a', '#232830', '#e2b055'],
    canvas: { background: '#13161a', pattern: 'dots', patternColor: '#262c35' },
    accent: '#e2b055',
    selectionFill: 'rgba(226, 176, 85, 0.15)',
    wireColor: '#8a94a3',
    wireHoverColor: '#dce3ee',
    wireHalo: 'rgba(226, 176, 85, 0.24)',
    portStroke: '#5f6978',
    frameOutline: '#3a414d',
    frameLabel: '#b8c2d0',
  },
  {
    id: 'darkroom',
    name: 'Darkroom Pro',
    swatches: ['#14171b', '#1e2228', '#d9a441'],
    canvas: { background: '#14171b', pattern: 'dots', patternColor: '#2a3038' },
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
    swatches: ['#e4ebe6', '#f5f8f6', '#145244'],
    canvas: { background: '#e4ebe6', pattern: 'grid', patternColor: '#cdd9d1' },
    accent: '#145244',
    selectionFill: 'rgba(20, 82, 68, 0.09)',
    wireColor: '#4d6056',
    wireHoverColor: '#1d2d25',
    wireHalo: 'rgba(20, 82, 68, 0.18)',
    portStroke: '#849a8e',
    frameOutline: '#b5c5bb',
    frameLabel: '#51635a',
  },
  {
    id: 'folio',
    name: 'Folio',
    swatches: ['#eae7e0', '#faf9f6', '#8a2846'],
    canvas: { background: '#eae7e0', pattern: 'dots', patternColor: '#ccc6ba' },
    accent: '#8a2846',
    selectionFill: 'rgba(138, 40, 70, 0.09)',
    wireColor: '#69625a',
    wireHoverColor: '#332e28',
    wireHalo: 'rgba(138, 40, 70, 0.18)',
    portStroke: '#a29a90',
    frameOutline: '#ccc6ba',
    frameLabel: '#69625a',
  },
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
]

/** Every look the app can show, Studio's two faces included. */
export const RESOLVED_STUDIO_THEMES: readonly StudioTheme[] = Object.freeze(
  THEMES.map((theme): StudioTheme => Object.freeze({ ...theme, swatches: Object.freeze(theme.swatches), canvas: Object.freeze(theme.canvas) })),
)

/** The switcher's choices, in order. */
export const STUDIO_THEME_CHOICES: readonly { readonly id: StudioThemeId; readonly name: string }[] = Object.freeze(
  [
    { id: 'studio', name: 'Studio' },
    { id: 'darkroom', name: 'Darkroom Pro' },
    { id: 'drafting', name: 'Drafting' },
    { id: 'folio', name: 'Folio' },
    { id: 'default', name: 'Current' },
  ].map((choice) => Object.freeze(choice as { id: StudioThemeId; name: string })),
)

const choiceIds = new Set<unknown>(STUDIO_THEME_CHOICES.map((choice) => choice.id))
const byResolvedId = new Map<unknown, StudioTheme>(RESOLVED_STUDIO_THEMES.map((theme) => [theme.id, theme]))

/**
 * A stored or passed theme id as a switcher choice. Studio's two faces, once separate themes, read
 * as Studio. Anything else that is not a choice is Studio too.
 */
export function parseStudioThemeId(raw: unknown): StudioThemeId {
  return choiceIds.has(raw) ? (raw as StudioThemeId) : DEFAULT_STUDIO_THEME_ID
}

/** Whether `raw` is one of the two ids Studio's faces were stored under before Studio existed. */
export const isLegacyStudioFace = (raw: unknown): raw is 'studio-dock' | 'nocturne' => raw === 'studio-dock' || raw === 'nocturne'

export function parseStudioColorMode(raw: unknown): StudioColorMode {
  return raw === 'system' || raw === 'light' || raw === 'dark' ? raw : DEFAULT_STUDIO_COLOR_MODE
}

/** The look on screen for a choice: Studio follows its mode, and the system's preference under `system`. */
export function resolveStudioThemeId(id: StudioThemeId, mode: StudioColorMode, systemDark: boolean): ResolvedStudioThemeId {
  if (id !== 'studio') return id
  return mode === 'dark' || (mode === 'system' && systemDark) ? 'nocturne' : 'studio-dock'
}

/** The look of `resolved`. An id that is not known gets Studio's light face. */
export function studioThemeById(resolved: ResolvedStudioThemeId): StudioTheme {
  return byResolvedId.get(resolved) ?? byResolvedId.get('studio-dock')!
}

/** The choice `step` places along the switcher's list, wrapping at both ends. */
export function nextStudioThemeId(id: StudioThemeId, step: 1 | -1 = 1): StudioThemeId {
  const at = STUDIO_THEME_CHOICES.findIndex((choice) => choice.id === parseStudioThemeId(id))
  const n = STUDIO_THEME_CHOICES.length
  return STUDIO_THEME_CHOICES[(at + step + n) % n]?.id ?? DEFAULT_STUDIO_THEME_ID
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

/** Whether `resolved` displays the tool dock horizontally along the bottom edge: both faces of Studio. */
export const isHorizontalDockTheme = (resolved: ResolvedStudioThemeId): boolean => resolved === 'studio-dock' || resolved === 'nocturne'

/** A theme whose own backdrop is dark (Darkroom Pro, Studio's dark face). */
export const isDarkStudioTheme = (theme: StudioTheme): boolean => isDarkHexColor(theme.canvas.background)

/** Frame outlines and names on a dark backdrop under a light theme. */
const FRAME_ON_DARK = { outline: '#3c434f', label: '#b4becd' } as const
/** A dark theme's frames over a board that keeps a light backdrop of its own. */
const DARK_THEME_FRAME_ON_LIGHT = { outline: '#b8c0cf', label: '#555f70' } as const

/** The colours frame outlines and names are drawn in over the backdrop actually on screen. */
export function frameColorsFor(theme: StudioTheme, canvasDark: boolean): { outline: string; label: string } {
  const own = { outline: theme.frameOutline, label: theme.frameLabel }
  if (isDarkStudioTheme(theme)) return canvasDark ? own : DARK_THEME_FRAME_ON_LIGHT
  return canvasDark ? FRAME_ON_DARK : own
}
