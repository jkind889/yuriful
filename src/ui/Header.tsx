import { useEffect, useRef } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { boardLocked } from '../editor/Editor.ts'
import type { Editor } from '../editor/Editor.ts'
import { SETTLE_ON_LEAVE } from '../editor/settleOnLeave.ts'
import type { SaveState } from '../model/types.ts'
import { AppearanceMenu } from './AppearanceMenu.tsx'
import { CanvasOptionsMenu } from './CanvasOptionsMenu.tsx'
import { FrameNavigator, FrameTour } from './FrameNavigation.tsx'
import { useEditorState } from './useEditorState.ts'

interface StatusView {
  label: string
  tone: 'ok' | 'pending' | 'bad' | 'idle'
  detail?: string
}

/** `place` is the vault folder's own name when the board is kept in a vault; absent for this browser's storage. */
export function describeSave(s: SaveState, place?: string): StatusView {
  switch (s.kind) {
    case 'loading':
      return { label: 'Loading…', tone: 'idle' }
    case 'new':
      return { label: 'Not saved yet', tone: 'idle', detail: `Nothing on this board yet. Changes save automatically ${place === undefined ? 'on this device' : `to ${place}`}.` }
    case 'dirty':
      return { label: 'Unsaved changes', tone: 'pending' }
    case 'saving':
      return { label: 'Saving…', tone: 'pending' }
    case 'saved':
      return { label: place === undefined ? 'Saved on this device' : `Saved to ${place}`, tone: 'ok' }
    case 'error':
      return { label: s.unreachable ? 'Can’t reach Yuriful' : 'Couldn’t save', tone: 'bad', detail: s.message }
    case 'unavailable':
      return { label: 'Not saving', tone: 'bad', detail: s.message }
  }
}

/** `nameNew`: a new board of a folder (B4), whose name is selected and ready to type once it has opened. */
export function Header({ editor, nameNew = false }: { editor: Editor | null; nameNew?: boolean }) {
  const state = useEditorState(editor)
  const title = state?.title ?? ''
  const titleField = useRef<HTMLInputElement>(null)
  const named = useRef(false)
  const fresh = nameNew && !!state?.ready && state.save.kind === 'new' && !boardLocked(state)

  useEffect(() => {
    if (!fresh || named.current) return
    named.current = true
    titleField.current?.focus() // selects the name (onFocus)
  }, [fresh])

  useEffect(() => {
    document.title = title ? `${title} · yuriful` : 'yuriful'
  }, [title])

  const commitTitle = (input: HTMLInputElement) => {
    if (!editor) return
    input.value = editor.setTitle(input.value)
  }
  const onTitleKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') e.currentTarget.blur()
    if (e.key === 'Escape') {
      e.currentTarget.value = title
      e.currentTarget.blur()
    }
  }

  const status = state ? describeSave(state.save, editor?.place) : describeSave({ kind: 'loading' })

  return (
    <header className="header">
      <div className="header-start">
        <div className="wordmark">yuriful</div>
        {editor && state?.ready && <FrameNavigator editor={editor} state={state} />}
        {editor && state?.ready && <FrameTour editor={editor} state={state} />}
      </div>
      <input
        ref={titleField}
        key={title}
        className="title-input"
        aria-label="Board title"
        defaultValue={title}
        placeholder="Untitled board"
        maxLength={120}
        spellCheck={false}
        disabled={!state?.ready || boardLocked(state)}
        onBlur={(e) => commitTitle(e.currentTarget)}
        onKeyDown={onTitleKey}
        onFocus={(e) => e.currentTarget.select()}
        {...{ [SETTLE_ON_LEAVE]: '' }}
      />
      <div className="save-area">
        {editor && state?.ready && <AppearanceMenu editor={editor} appearance={state.appearance} disabled={boardLocked(state)} />}
        <CanvasOptionsMenu editor={editor} />
        <div className={`save-status tone-${status.tone}`} role="status" aria-live="polite" title={status.detail}>
          <span className="save-dot" aria-hidden="true" />
          <span>{status.label}</span>
        </div>
        {state?.save.kind === 'error' && (
          <button type="button" className="text-btn" onClick={() => editor?.retrySave()}>
            Retry
          </button>
        )}
      </div>
    </header>
  )
}
