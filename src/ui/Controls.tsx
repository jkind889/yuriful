import type { ReactNode } from 'react'
import type { Editor, EditorState } from '../editor/Editor.ts'
import { MAX_ZOOM, MIN_ZOOM } from '../model/doc.ts'
import type { CornerPlacement } from '../model/workspaceLayout.ts'
import { IconButton } from './IconButton.tsx'
import { FitIcon, MinusIcon, PlusIcon, RedoIcon, UndoIcon } from './icons.tsx'

/** What moves a bottom control: its grip, and the place it was moved to (`default` or none: where the theme puts it). */
interface Movable {
  dragHandle?: ReactNode
  cornerZone?: CornerPlacement['zone']
}

const dockZone = (zone: CornerPlacement['zone'] | undefined) => (zone && zone !== 'default' ? zone : undefined)
/** The corner class the themes already place: a control moved to the other corner takes that corner's class. */
const cornerClass = (home: 'left' | 'right', zone: CornerPlacement['zone'] | undefined) =>
  zone === 'bottom-left' ? 'controls-left' : zone === 'bottom-right' ? 'controls-right' : `controls-${home}`

export function HistoryControls({ editor, state, dragHandle, cornerZone }: { editor: Editor; state: EditorState } & Movable) {
  const locked = state.readOnly !== null // a read-only board cannot be changed, by undo either
  return (
    <div className={`floating controls ${cornerClass('left', cornerZone)}`} role="group" aria-label="History" data-dock-zone={dockZone(cornerZone)}>
      {dragHandle}
      <IconButton label="Undo" shortcut="Ctrl+Z" keys="Control+Z Meta+Z" disabled={locked || !state.canUndo} onClick={() => editor.undo()}>
        <UndoIcon />
      </IconButton>
      <IconButton label="Redo" shortcut="Ctrl+Shift+Z" keys="Control+Shift+Z Meta+Shift+Z Control+Y" disabled={locked || !state.canRedo} onClick={() => editor.redo()}>
        <RedoIcon />
      </IconButton>
    </div>
  )
}

export function ZoomControls({ editor, state, dragHandle, cornerZone }: { editor: Editor; state: EditorState } & Movable) {
  const zoom = state.viewport.zoom
  const pct = `${Math.round(zoom * 100)}%`
  return (
    <div className={`floating controls ${cornerClass('right', cornerZone)}`} role="group" aria-label="Zoom" data-dock-zone={dockZone(cornerZone)}>
      {dragHandle}
      <IconButton label="Zoom out" shortcut="-" keys="-" disabled={zoom <= MIN_ZOOM + 1e-6} onClick={() => editor.zoomBy(1 / 1.25)}>
        <MinusIcon />
      </IconButton>
      <button
        type="button"
        className="zoom-readout"
        aria-label={`Zoom ${pct}. Reset to 100%`}
        aria-keyshortcuts="0"
        data-tip="Reset to 100% (0)"
        data-tip-side="top"
        onClick={() => editor.resetZoom()}
      >
        {pct}
      </button>
      <IconButton label="Zoom in" shortcut="+" keys="+ =" disabled={zoom >= MAX_ZOOM - 1e-6} onClick={() => editor.zoomBy(1.25)}>
        <PlusIcon />
      </IconButton>
      <span className="divider" aria-hidden="true" />
      <IconButton label="Fit to content" shortcut="Shift+1" keys="Shift+1" onClick={() => editor.fit()}>
        <FitIcon />
      </IconButton>
    </div>
  )
}
