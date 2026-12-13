// Resolved by the browser test bundle only. The editor still schedules and
// commits real saves. Interaction specs can shorten the idle period between
// an edit and its IndexedDB check without moving the page clock.
import { Autosaver as BoardAutosaver } from '../src/persistence/autosave.ts'
import type { AutosaverOptions } from '../src/persistence/autosave.ts'

export class Autosaver extends BoardAutosaver {
  constructor(options: AutosaverOptions) {
    super('__quickBoardSave' in window ? { debounceMs: 60, ...options } : options)
  }
}
