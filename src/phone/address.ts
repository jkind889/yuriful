/**
 * The phone link serves this page at the editor's own addresses (`/boards`, `/b/<name>`). Opened by
 * its file name, as on a development server, the address is in `?at=`.
 */
const FILE = '/phone.html'

export function phonePath(location: Pick<Location, 'pathname' | 'search'>): string {
  if (location.pathname !== FILE) return location.pathname
  const at = new URLSearchParams(location.search).get('at')
  return at?.startsWith('/') ? at : '/boards'
}

/** The link to `path` that stays in the phone view. */
export function phoneHref(path: string, location: Pick<Location, 'pathname'> = window.location): string {
  return location.pathname === FILE ? `${FILE}?at=${encodeURIComponent(path)}` : path
}
