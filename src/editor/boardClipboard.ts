import { DEFAULT_VIEWPORT, parseDoc, serializeDoc } from '../model/doc.ts'
import { DOC_VERSION } from '../model/types.ts'
import type { Scene } from '../model/types.ts'

/**
 * Board objects on the clipboard (copy, cut and paste outside a text edit). The records travel in
 * the clipboard itself, under this type, as JSON: nothing is remembered in the app, so a paste reads
 * only what the clipboard holds, and it is read back exactly as strictly as a stored board.
 */
export const BOARD_CLIPBOARD_TYPE = 'application/x-yuriful-objects'

/** What was copied: the records, and the ids of the things that were explicitly selected. */
export interface BoardClipboard {
  scene: Scene
  selected: ReadonlySet<string>
}

/** The records written as a stored board would be (`serializeDoc`), with the selected ids beside them. */
export function encodeBoardClipboard(scene: Scene, selected: readonly string[]): string {
  const board = serializeDoc({
    version: DOC_VERSION,
    title: 'Clipboard',
    frames: [...scene.frames],
    objects: [...scene.objects],
    ...(scene.wires?.length ? { wires: [...scene.wires] } : {}),
    viewport: { ...DEFAULT_VIEWPORT },
  })
  return JSON.stringify({ yuriful: 1, board, selected })
}

/**
 * The records on the clipboard, or null when the data is not Yuriful's or would not load as a board
 * (`parseDoc`: malformed, a duplicate id, rich text over the bounds). Never throws.
 */
export function decodeBoardClipboard(raw: string): BoardClipboard | null {
  try {
    const data: unknown = JSON.parse(raw)
    if (typeof data !== 'object' || data === null) return null
    const { yuriful, board, selected } = data as Record<string, unknown>
    if (yuriful !== 1 || !Array.isArray(selected)) return null
    // Links are checked against the board the paste lands on (`addCopies`), not the payload's own frames, and
    // so is a Rows tile's scale: folded where the paste is no tile (rule R6).
    const doc = parseDoc(board, { keepLinks: true, keepScales: true })
    if (!doc) return null
    return {
      scene: { frames: doc.frames, objects: doc.objects, ...(doc.wires && { wires: doc.wires }) },
      selected: new Set(selected.filter((id): id is string => typeof id === 'string')),
    }
  } catch {
    return null
  }
}
