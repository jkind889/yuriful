import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import { isDarkStudioTheme, resolveStudioThemeId, STUDIO_THEME_CHOICES, studioThemeById } from '../model/studioThemes.ts'
import type { StudioColorMode, StudioTheme } from '../model/studioThemes.ts'
import { isDefaultWorkspaceLayout, isRightSidebarDocked } from '../model/workspaceLayout.ts'
import { workspaceLayout } from '../persistence/layoutStore.ts'
import { studioTheme } from '../persistence/themeStore.ts'

function Swatches({ theme }: { theme: StudioTheme }) {
  return (
    <span className="theme-swatches" aria-hidden="true">
      {theme.swatches.map((hex, i) => (
        <span key={i} className="theme-swatch" style={{ backgroundColor: hex }} />
      ))}
    </span>
  )
}

const chevron = (d: string) => (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
)

const modeIcon = (children: ReactNode) => (
  <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    {children}
  </svg>
)
const SunIcon = () =>
  modeIcon(
    <>
      <circle cx="8" cy="8" r="2.75" />
      <path d="M8 1.75v1.5M8 12.75v1.5M1.75 8h1.5M12.75 8h1.5M3.58 3.58l1.06 1.06M11.36 11.36l1.06 1.06M3.58 12.42l1.06-1.06M11.36 4.64l1.06-1.06" />
    </>,
  )
const MoonIcon = () => modeIcon(<path d="M13.25 9.6A5.5 5.5 0 0 1 6.4 2.75a5.5 5.5 0 1 0 6.85 6.85Z" />)

const MODES: ReadonlyArray<{ value: StudioColorMode; label: string }> = [
  { value: 'system', label: 'Auto' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

/**
 * Up and Down, Home and End move the focus along the theme options; from Studio's Auto, Light and
 * Dark they go on from Studio. Left and Right move along Auto, Light and Dark.
 */
function moveAmongOptions(e: ReactKeyboardEvent<HTMLDivElement>) {
  const active = document.activeElement
  const modes = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('.theme-mode-choice')]
  const inModes = modes.indexOf(active as HTMLButtonElement)
  if (inModes >= 0 && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    e.preventDefault()
    modes[(inModes + (e.key === 'ArrowRight' ? 1 : modes.length - 1)) % modes.length]?.focus()
    return
  }
  const options = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('.theme-option')]
  // A Studio mode stands just below Studio: Up returns to Studio, Down goes on to the next option.
  const at = inModes >= 0 ? (e.key === 'ArrowUp' ? 1 : 0) : options.indexOf(active as HTMLButtonElement)
  const last = options.length - 1
  const to =
    e.key === 'ArrowDown' ? (at < 0 ? 0 : at === last ? 0 : at + 1)
    : e.key === 'ArrowUp' ? (at <= 0 ? last : at - 1)
    : e.key === 'Home' ? 0
    : e.key === 'End' ? last
    : null
  if (to === null) return
  e.preventDefault()
  options[to]?.focus()
}

/** A text on the canvas is being typed into: the switcher must leave the focus with it. */
const editingText = () => document.activeElement instanceof HTMLElement && document.activeElement.isContentEditable

/** One press between Studio's light and dark faces, shown while Studio is the theme. */
function ModeToggle({ dark }: { dark: boolean }) {
  const label = dark ? 'Switch to light mode' : 'Switch to dark mode'
  return (
    <button
      type="button"
      className="text-btn theme-mode-btn"
      aria-label={label}
      title={label}
      // A press leaves a text being typed into on the canvas with the focus.
      onMouseDown={(e) => {
        if (editingText()) e.preventDefault()
      }}
      // Space presses the button and starts no hand tool.
      onKeyDown={(e) => {
        if (e.key === ' ') e.stopPropagation()
      }}
      onClick={() => studioTheme.toggleLightDark()}
    >
      {dark ? <SunIcon /> : <MoonIcon />}
    </button>
  )
}

/** Left and Right move along a row of segmented choices. */
function moveAlongGroup(e: ReactKeyboardEvent<HTMLDivElement>) {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
  const choices = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button')]
  const at = choices.indexOf(document.activeElement as HTMLButtonElement)
  if (at < 0) return
  e.preventDefault()
  choices[(at + (e.key === 'ArrowRight' ? 1 : choices.length - 1)) % choices.length]?.focus()
}

/** The inspector and layer list docked as a sidebar or floating over the board, and every panel back in place. */
function LayoutChoices() {
  const layout = useSyncExternalStore(workspaceLayout.subscribe, workspaceLayout.get)
  const docked = isRightSidebarDocked(layout)
  const group = useRef<HTMLDivElement>(null)
  return (
    <div className="theme-layout">
      <div className="theme-layout-head">
        <span className="theme-panel-title">Layout</span>
        {!isDefaultWorkspaceLayout(layout) && (
          <button
            type="button"
            className="text-btn theme-layout-reset"
            onClick={() => {
              workspaceLayout.reset()
              // The button goes with the custom layout: the focus stays in the panel.
              group.current?.querySelector<HTMLButtonElement>('button')?.focus() // Floating, the default
            }}
          >
            Reset layout
          </button>
        )}
      </div>
      <div ref={group} className="theme-layout-group" role="group" aria-label="Sidebar layout" onKeyDown={moveAlongGroup}>
        <button type="button" className="theme-mode-choice theme-layout-choice" aria-pressed={!docked} onClick={() => workspaceLayout.setSidebarDocked(false)}>
          Floating
        </button>
        <button type="button" className="theme-mode-choice theme-layout-choice" aria-pressed={docked} onClick={() => workspaceLayout.setSidebarDocked(true)}>
          Docked
        </button>
      </div>
    </div>
  )
}

/** The studio theme: how the app around a board looks, kept on this device. Never changes a board. */
export function ThemeSwitcher() {
  const [open, setOpen] = useState(false)
  const snap = useSyncExternalStore(studioTheme.subscribe, studioTheme.get)
  const wrapper = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const onScreen = studioThemeById(snap.resolved)
  const studioFace = studioThemeById(resolveStudioThemeId('studio', snap.mode, snap.systemDark))
  const studio = snap.id === 'studio'

  useEffect(() => {
    if (!open) return
    // Unless a text is being typed into, the keys go to the options from the moment the panel opens.
    if (!editingText()) wrapper.current?.querySelector<HTMLButtonElement>('.theme-option[aria-pressed="true"]')?.focus()
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node && !wrapper.current?.contains(e.target)) setOpen(false)
    }
    // The focus moving on to another field or panel closes the switcher, so the two never share Escape.
    const focusElsewhere = (e: FocusEvent) => {
      const to = e.target
      if (!(to instanceof HTMLElement) || to === document.body || to.isContentEditable || wrapper.current?.contains(to)) return
      setOpen(false)
    }
    const onEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const active = document.activeElement
      const inside = active instanceof Node && !!wrapper.current?.contains(active)
      // Another field or panel holding the focus keeps its own Escape.
      if (!inside && active instanceof HTMLElement && active !== document.body && !active.isContentEditable) return
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
      if (inside) trigger.current?.focus()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', focusElsewhere, true)
    document.addEventListener('keydown', onEscape, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', focusElsewhere, true)
      document.removeEventListener('keydown', onEscape, true)
    }
  }, [open])

  const option = (id: (typeof STUDIO_THEME_CHOICES)[number]['id'], name: string, swatches: StudioTheme) => (
    <button key={id} type="button" className="theme-option" aria-pressed={snap.id === id} onClick={() => studioTheme.set(id)}>
      <Swatches theme={swatches} />
      <span className="theme-option-name">{name}</span>
    </button>
  )

  return (
    <div className="theme-controls">
      {studio && <ModeToggle dark={isDarkStudioTheme(onScreen)} />}
      <div
        className="appearance-menu theme-switcher"
        ref={wrapper}
        // A press leaves a text being typed into on the canvas with the focus, and the focus never
        // falls from the panel to the page (where Delete would reach a selected card).
        onMouseDown={(e) => {
          if (editingText() || !(e.target instanceof Element && e.target.closest('button'))) e.preventDefault()
        }}
        onKeyDown={(e) => {
          // Open, every key belongs to the switcher; closed, Space presses the trigger and starts no hand tool.
          if (open || e.key === ' ') e.stopPropagation()
        }}
      >
        <button
          ref={trigger}
          type="button"
          className="text-btn theme-switcher-btn"
          aria-label="Theme"
          title="Theme"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={() => setOpen(!open)}
        >
          <Swatches theme={onScreen} />
          <span className="theme-switcher-label">Theme</span>
        </button>
        {open && (
          <div className="appearance-panel theme-switcher-panel" id={panelId} role="region" aria-label="Theme">
            <div className="theme-panel-head">
              <span className="theme-panel-title">Theme</span>
              <span className="theme-steps">
                <button type="button" className="theme-step-btn" aria-label="Previous theme" title="Previous theme" onClick={() => studioTheme.cycle(-1)}>
                  {chevron('M10 3.5 5.5 8l4.5 4.5')}
                </button>
                <button type="button" className="theme-step-btn" aria-label="Next theme" title="Next theme" onClick={() => studioTheme.cycle(1)}>
                  {chevron('M6 3.5 10.5 8 6 12.5')}
                </button>
              </span>
            </div>
            <div className="theme-options" onKeyDown={moveAmongOptions}>
              {STUDIO_THEME_CHOICES.map((choice) =>
                choice.id === 'studio' ? (
                  <div key={choice.id} className="theme-studio">
                    {option(choice.id, choice.name, studioFace)}
                    <div className="theme-mode-group" role="group" aria-label="Studio appearance">
                      {MODES.map((m) => (
                        <button
                          key={m.value}
                          type="button"
                          className="theme-mode-choice"
                          aria-pressed={studio && snap.mode === m.value}
                          onClick={() => studioTheme.setMode(m.value)}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                    <hr className="theme-divider" />
                  </div>
                ) : (
                  option(choice.id, choice.name, studioThemeById(choice.id))
                ),
              )}
            </div>
            <hr className="theme-divider" />
            <LayoutChoices />
          </div>
        )}
      </div>
    </div>
  )
}
