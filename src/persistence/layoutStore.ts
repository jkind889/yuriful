import { DEFAULT_WORKSPACE_LAYOUT, isDefaultWorkspaceLayout, isRightSidebarDocked, parsePlacement, parseWorkspaceLayout, placePanel, sameWorkspaceLayout } from '../model/workspaceLayout.ts'
import type { SideOrder, WorkspaceLayout, WorkspacePanelId } from '../model/workspaceLayout.ts'

export const WORKSPACE_LAYOUT_KEY = 'yuriful.workspaceLayout.v1'

const freeze = (layout: WorkspaceLayout): WorkspaceLayout =>
  Object.freeze({
    tools: Object.freeze({ ...layout.tools }),
    inspector: Object.freeze({ ...layout.inspector }),
    layers: Object.freeze({ ...layout.layers }),
    history: Object.freeze({ ...layout.history }),
    zoom: Object.freeze({ ...layout.zoom }),
    sideOrder: Object.freeze([layout.sideOrder[0], layout.sideOrder[1]]) as SideOrder,
  })

function readStored(raw: string | null): WorkspaceLayout {
  if (raw === null) return DEFAULT_WORKSPACE_LAYOUT
  try {
    return freeze(parseWorkspaceLayout(JSON.parse(raw)))
  } catch {
    return DEFAULT_WORKSPACE_LAYOUT
  }
}

/** Where the panels around the canvas sit, kept on this device. Never changes a board. */
export function createLayoutStore(storage = () => window.localStorage) {
  const listeners = new Set<() => void>()
  let snapshot: WorkspaceLayout | undefined

  const notify = () => {
    for (const listener of listeners) listener()
  }

  function get(): WorkspaceLayout {
    if (snapshot === undefined) {
      try {
        snapshot = readStored(storage().getItem(WORKSPACE_LAYOUT_KEY))
      } catch {
        snapshot = DEFAULT_WORKSPACE_LAYOUT
      }
    }
    return snapshot
  }

  /** Replaces the snapshot only when something changed, and says whether it did. */
  const commit = (next: WorkspaceLayout): boolean => {
    if (sameWorkspaceLayout(get(), next)) return false
    snapshot = freeze(next)
    return true
  }

  const persist = () => {
    try {
      const layout = get()
      if (isDefaultWorkspaceLayout(layout)) storage().removeItem(WORKSPACE_LAYOUT_KEY)
      else storage().setItem(WORKSPACE_LAYOUT_KEY, JSON.stringify(layout))
    } catch {
      // The layout still applies for this session when local storage is unavailable.
    }
  }

  const apply = (next: WorkspaceLayout) => {
    if (!commit(next)) return
    persist()
    notify()
  }

  return {
    get,
    setPanel<K extends WorkspacePanelId>(panel: K, placement: WorkspaceLayout[K], sideOrder?: SideOrder) {
      apply(placePanel(get(), panel, parsePlacement(panel, placement), sideOrder))
    },
    /** Docked sidebar on, or back to the floating drawers. */
    toggleSidebarDock() {
      const zone = isRightSidebarDocked(get()) ? 'default' : 'dock-right'
      apply({ ...get(), inspector: { zone }, layers: { zone } })
    },
    /** The inspector and layer list docked right (`true`) or floating in their drawers (`false`). */
    setSidebarDocked(docked: boolean) {
      const zone = docked ? 'dock-right' : 'default'
      apply({ ...get(), inspector: { zone }, layers: { zone } })
    },
    reset() {
      apply(DEFAULT_WORKSPACE_LAYOUT)
    },
    /** Another tab moved a panel: follow it without writing it back. */
    syncFromStorage(raw: string | null) {
      const next = readStored(raw)
      if (sameWorkspaceLayout(get(), next)) return
      snapshot = next
      notify()
    },
    subscribe(listener: () => void) {
      get()
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

export const workspaceLayout = createLayoutStore()

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    // A null key: another tab cleared local storage, so nothing is stored now.
    if (e.key !== WORKSPACE_LAYOUT_KEY && e.key !== null) return
    try {
      workspaceLayout.syncFromStorage(window.localStorage.getItem(WORKSPACE_LAYOUT_KEY))
    } catch {
      workspaceLayout.syncFromStorage(null)
    }
  })
}
