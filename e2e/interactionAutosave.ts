// Resolved by the browser test bundle only. The editor still schedules and
// commits real saves. Interaction specs can shorten the idle period between
// an edit and its IndexedDB check without moving the page clock.
import { Autosaver as BoardAutosaver } from '../src/persistence/autosave.ts'
import type { AutosaverOptions } from '../src/persistence/autosave.ts'

export class Autosaver extends BoardAutosaver {
  constructor(options: AutosaverOptions) {
    const quick = '__quickBoardSave' in window
    if (quick) (window as unknown as { __quickBoardSaveActive?: boolean }).__quickBoardSaveActive = true
    super(quick ? { debounceMs: 60, ...options } : options)
  }
}
