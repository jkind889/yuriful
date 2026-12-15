import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { boardLocked } from '../editor/Editor.ts'
import type { Editor } from '../editor/Editor.ts'
import { SETTLE_ON_LEAVE } from '../editor/settleOnLeave.ts'
import type { SaveState } from '../model/types.ts'
import { STARTUP_UNREACHABLE_MESSAGE } from '../persistence/hydrate.ts'
import type { LiveAgents, LiveAgentsState } from '../persistence/liveClient.ts'
import { AppearanceMenu } from './AppearanceMenu.tsx'
import { BoardMenu } from './BoardMenu.tsx'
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

/** V1: "Codex connected", or "2 agents connected" with each name in its title; null when none is. */
export function describeAgents(agents: LiveAgentsState['agents']): { label: string; title?: string } | null {
  if (agents.length === 0) return null
  const names = agents.map((a) => a.name)
  return agents.length === 1 ? { label: `${names[0]} connected` } : { label: `${agents.length} agents connected`, title: names.join(', ') }
}

/** V1 of the Slice 6 plan's spec: which agents are connected, pulsing when one reads the selection or takes a picture. Never takes the focus. */
function AgentStatus({ live }: { live: LiveAgents }) {
  const state = useSyncExternalStore(live.subscribe, live.get)
  const shown = describeAgents(state.agents)
  if (!shown) return null
  return (
    <div className="agent-status" role="status" title={shown.title}>
      <span key={state.pulses} className={`agent-dot${state.pulsing ? ' is-pulse' : ''}`} aria-hidden="true" />
      <span>{shown.label}</span>
    </div>
  )
}

/**
 * `nameNew`: a new board of a folder (B4), whose name is selected and ready to type once it has opened.
 * `folder`: the folder the board is kept in, with its key; null for this browser's storage, and for a tab
 * that could not reach Yuriful as it started (B18). `agents`: the connected agents of the live link, only in a folder (V1).
 */
export function Header({ editor, nameNew = false, folder = null, agents = null }: { editor: Editor | null; nameNew?: boolean; folder?: { vault?: string } | null; agents?: LiveAgents | null }) {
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
  // B18: with a folder, except on a tab that opened read-only because Yuriful could not be reached.
  const boardMenu = folder !== null && editor !== null && state?.readOnly !== STARTUP_UNREACHABLE_MESSAGE

  return (
    <header className="header">
      <div className="header-start">
        <div className="wordmark">yuriful</div>
        {editor && state?.ready && <FrameNavigator editor={editor} state={state} />}
        {editor && state?.ready && <FrameTour editor={editor} state={state} />}
      </div>
      <div className="title-field">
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
        {boardMenu && <BoardMenu vault={folder.vault} title={title} disabled={!!state && (state.editingText || state.cropping)} />}
      </div>
      <div className="save-area">
        {editor && state?.ready && <AppearanceMenu editor={editor} appearance={state.appearance} disabled={boardLocked(state)} />}
        <CanvasOptionsMenu editor={editor} />
        {agents && <AgentStatus live={agents} />}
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
