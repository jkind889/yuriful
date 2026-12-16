import { useSyncExternalStore } from 'react'
import { boardLocked } from '../editor/Editor.ts'
import type { Editor, EditorState } from '../editor/Editor.ts'
import { isHorizontalDockTheme } from '../model/studioThemes.ts'
import { studioTheme } from '../persistence/themeStore.ts'
import { IconButton } from './IconButton.tsx'
import { FrameIcon, HandIcon, ImageIcon, NoteIcon, SelectIcon, TextIcon, WireIcon } from './icons.tsx'

export function Toolbar({ editor, state, onAddImage }: { editor: Editor; state: EditorState; onAddImage: () => void }) {
  const hand = state.tool === 'hand'
  const locked = boardLocked(state) // read-only boards, and one being copied into, can only be panned and zoomed
  const { resolved } = useSyncExternalStore(studioTheme.subscribe, studioTheme.get)
  const orientation = isHorizontalDockTheme(resolved) ? 'horizontal' : 'vertical'
  return (
    <div className="floating toolbar" role="toolbar" aria-label="Tools" aria-orientation={orientation}>
      <IconButton
        label="Select"
        shortcut="V"
        keys="V"
        tipSide="right"
        pressed={state.tool === 'select' && !state.handActive}
        disabled={locked}
        onClick={() => editor.setTool('select')}
      >
        <SelectIcon />
      </IconButton>
      <IconButton label="Hand (pan)" shortcut="H" keys="H" tipSide="right" pressed={hand} onClick={() => editor.setTool('hand')}>
        <HandIcon />
      </IconButton>
      <IconButton label="Add image" shortcut="I" keys="I" tipSide="right" disabled={locked} onClick={onAddImage}>
        <ImageIcon />
      </IconButton>
      <IconButton label="Text" shortcut="T" keys="T" tipSide="right" pressed={state.tool === 'text'} disabled={locked} onClick={() => editor.setTool('text')}>
        <TextIcon />
      </IconButton>
      <IconButton
        label="Frame"
        shortcut="F"
        keys="F"
        tipSide="right"
        pressed={state.tool === 'frame'}
        disabled={locked}
        onClick={() => editor.setTool(state.tool === 'frame' ? 'select' : 'frame')}
      >
        <FrameIcon />
      </IconButton>
      <IconButton
        label="Wire frames or cards"
        shortcut="W"
        keys="W"
        tipSide="right"
        pressed={state.tool === 'wire'}
        disabled={locked}
        onClick={() => editor.setTool(state.tool === 'wire' ? 'select' : 'wire')}
      >
        <WireIcon />
      </IconButton>
      {state.notes && (
        <IconButton
          label="Add note…"
          tipSide="right"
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
