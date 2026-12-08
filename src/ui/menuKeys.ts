import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'

/**
 * The keys of an open menu, shared by a row's actions on the board list (step 3c-2, point 2) and the
 * menu in the header (B17; 3d, point 5): Up and Down move through its items and stop at the ends, Home
 * and End go to the first and the last, Escape is `escape`, and Tab is `tab`, which closes the menu
 * and lets the key move on from wherever `tab` put the focus.
 */
export function menuKeyDown(e: ReactKeyboardEvent<HTMLElement>, menu: HTMLElement | null, close: { escape: () => void; tab: () => void }): void {
  const items = [...(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]
  const at = items.indexOf(document.activeElement as HTMLElement)
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    items[Math.max(0, Math.min(items.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus()
  } else if (e.key === 'Home' || e.key === 'End') {
    e.preventDefault()
    items[e.key === 'Home' ? 0 : items.length - 1]?.focus()
  } else if (e.key === 'Escape') {
    e.preventDefault()
    close.escape()
  } else if (e.key === 'Tab') {
    close.tab()
  }
}

/**
 * The pointer moving onto or over an item of the same two menus gives it the focus, so the item the
 * keys act on is the only one highlighted. Only a move counts: a menu that opens under a resting
 * pointer, or slides under it, keeps its focus, and leaving the menu leaves the focus where it was.
 * The item is under the pointer already, so focusing it does not scroll the page.
 */
export function menuPointerMove(e: ReactPointerEvent<HTMLElement>): void {
  const item = e.target instanceof Element ? e.target.closest<HTMLElement>('[role="menuitem"]') : null
  if (item && item !== document.activeElement && e.currentTarget.contains(item)) item.focus({ preventScroll: true })
}
