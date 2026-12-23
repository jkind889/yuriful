import { useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { boardLocked } from '../editor/Editor.ts'
import type { Editor, EditorState } from '../editor/Editor.ts'
import type { ResolvedStudioThemeId } from '../model/studioThemes.ts'
import { isHorizontalDockTheme } from '../model/studioThemes.ts'
import type { Orientation, ToolsPlacement } from '../model/workspaceLayout.ts'
import { studioTheme } from '../persistence/themeStore.ts'
import { IconButton } from './IconButton.tsx'
import { FrameIcon, HandIcon, ImageIcon, NoteIcon, SelectIcon, TextIcon, WireIcon } from './icons.tsx'

/** A docked zone sets the tools' direction; a floating toolbar keeps its own; otherwise the theme decides. */
export function toolbarOrientation(zone: ToolsPlacement['zone'] | undefined, override: Orientation | undefined, resolved: ResolvedStudioThemeId): Orientation {
  if (zone === 'bottom') return 'horizontal'
  if (zone === 'left' || zone === 'right') return 'vertical'
  return override ?? (isHorizontalDockTheme(resolved) ? 'horizontal' : 'vertical')
}

export function Toolbar({
  editor,
  state,
  onAddImage,
  dragHandle,
  zone,
  orientationOverride,
}: {
  editor: Editor
  state: EditorState
  onAddImage: () => void
  /** The grip that moves the tools (see `usePanelDrag`). */
  dragHandle?: ReactNode
  /** Where the tools were moved to; `default` or none leaves them where the theme puts them. */
  zone?: ToolsPlacement['zone']
  /** A floating toolbar keeps the orientation it was let go with. */
  orientationOverride?: Orientation
}) {
  const hand = state.tool === 'hand'
  const locked = boardLocked(state) // read-only boards, and one being copied into, can only be panned and zoomed
  const { resolved } = useSyncExternalStore(studioTheme.subscribe, studioTheme.get)
  const orientation = toolbarOrientation(zone, orientationOverride, resolved)
  // The tips open away from the nearest edge.
  const tipSide = orientation === 'horizontal' ? 'top' : zone === 'right' ? 'left' : 'right'
  return (
    <div
      className="floating toolbar"
      role="toolbar"
      aria-label="Tools"
      aria-orientation={orientation}
      data-orientation={orientation}
      data-dock-zone={zone && zone !== 'default' ? zone : undefined}
    >
      {dragHandle}
      <IconButton
        label="Select"
        shortcut="V"
        keys="V"
        tipSide={tipSide}
        pressed={state.tool === 'select' && !state.handActive}
        disabled={locked}
        onClick={() => editor.setTool('select')}
      >
        <SelectIcon />
      </IconButton>
      <IconButton label="Hand (pan)" shortcut="H" keys="H" tipSide={tipSide} pressed={hand} onClick={() => editor.setTool('hand')}>
        <HandIcon />
      </IconButton>
      <IconButton label="Add image" tip="Add image or video (I)" shortcut="I" keys="I" tipSide={tipSide} disabled={locked} onClick={onAddImage}>
        <ImageIcon />
      </IconButton>
      <IconButton label="Text" shortcut="T" keys="T" tipSide={tipSide} pressed={state.tool === 'text'} disabled={locked} onClick={() => editor.setTool('text')}>
        <TextIcon />
      </IconButton>
      <IconButton
        label="Frame"
        shortcut="F"
        keys="F"
        tipSide={tipSide}
        pressed={state.tool === 'frame'}
        disabled={locked}
        onClick={() => editor.setTool(state.tool === 'frame' ? 'select' : 'frame')}
      >
        <FrameIcon />
      </IconButton>
      <IconButton
        label="Wire frames or items"
        shortcut="W"
        keys="W"
        tipSide={tipSide}
        pressed={state.tool === 'wire'}
        disabled={locked}
        onClick={() => editor.setTool(state.tool === 'wire' ? 'select' : 'wire')}
      >
        <WireIcon />
      </IconButton>
      {state.notes && (
        <IconButton
          label="Insert existing note…"
          tipSide={tipSide}
          data-note-picker-opener=""
          pressed={state.notePicker === 'place'}
          disabled={locked}
          onClick={() => (state.notePicker === 'place' ? editor.closeNotePicker() : editor.openNotePicker('place'))}
        >
          <NoteIcon />
        </IconButton>
      )}
    </div>
  )
}
