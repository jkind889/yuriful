import { useSyncExternalStore } from 'react'

/**
 * The page's address, which the app changes in place without a load (step 3c, point 6): after a new
 * board's first save and after a rename. `replaceAddress` is the one place it is changed, so that what
 * shows it (the menu in the header, F1) follows it.
 */
const listeners = new Set<() => void>()

export function replaceAddress(address: string): void {
  if (window.location.pathname === address) return
  window.history.replaceState(window.history.state, '', address)
  for (const l of listeners) l()
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** The page's path now, kept up to date as `replaceAddress` changes it. */
export const usePathname = (): string => useSyncExternalStore(subscribe, () => window.location.pathname)
