import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { STUDIO_THEMES, studioThemeById } from '../model/studioThemes.ts'
import type { StudioTheme } from '../model/studioThemes.ts'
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

/** Arrow keys, Home and End move the focus along the theme options. */
function moveAmongOptions(e: ReactKeyboardEvent<HTMLDivElement>) {
  const options = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('.theme-option')]
  const at = options.indexOf(document.activeElement as HTMLButtonElement)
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

/** The studio theme: how the app around a board looks, kept on this device. Never changes a board. */
export function ThemeSwitcher() {
  const [open, setOpen] = useState(false)
  const current = useSyncExternalStore(studioTheme.subscribe, studioTheme.get)
  const wrapper = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panelId = useId()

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

  return (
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
        <Swatches theme={studioThemeById(current)} />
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
            {STUDIO_THEMES.map((theme) => (
              <button
                key={theme.id}
                type="button"
                className="theme-option"
                aria-pressed={theme.id === current}
                onClick={() => studioTheme.set(theme.id)}
              >
                <Swatches theme={theme} />
                <span className="theme-option-name">{theme.name}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
