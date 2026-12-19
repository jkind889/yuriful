import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from 'react'
import { boardLocked } from '../editor/Editor.ts'
import type { Editor } from '../editor/Editor.ts'
import { SETTLE_ON_LEAVE } from '../editor/settleOnLeave.ts'
import type { SaveState } from '../model/types.ts'
import { STARTUP_UNREACHABLE_MESSAGE } from '../persistence/hydrate.ts'
import type { LiveAgents, LiveAgentsState } from '../persistence/liveClient.ts'
import { AgentInbox, type AgentInboxProps } from './AgentInbox.tsx'
import { AppearanceMenu } from './AppearanceMenu.tsx'
import { BoardMenu } from './BoardMenu.tsx'
import type { BoardsWaiting } from './boardsWaiting.ts'
import { CanvasOptionsMenu } from './CanvasOptionsMenu.tsx'
import { FrameNavigator, FrameTour } from './FrameNavigation.tsx'
import { StashToggle } from './Inbox.tsx'
import { usePendingProposals, waitingRows } from './ProposalPanel.tsx'
import { ThemeSwitcher } from './ThemeSwitcher.tsx'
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
    <div className="agent-status" role="status" title={shown.title ?? shown.label}>
      <span key={state.pulses} className={`agent-dot${state.pulsing ? ' is-pulse' : ''}`} aria-hidden="true" />
      <span>{shown.label}</span>
    </div>
  )
}

/** The Proposals button and the panel it opens (T53): whether the panel is open, its id, and the button's element. */
export interface ProposalsToggle {
  open: boolean
  panelId: string
  onToggle(): void
}

/**
 * T53: the Proposals button, in the header of a board kept in a folder while rows wait or the panel is open.
 * A press with the mouse leaves the focus where it was, so a text being edited stays open.
 */
function ProposalsButton({ editor, toggle, button }: { editor: Editor; toggle: ProposalsToggle; button: RefObject<HTMLButtonElement | null> }) {
  const waiting = waitingRows(usePendingProposals(editor))
  if (waiting === 0 && !toggle.open) return null
  return (
    <button
      ref={button}
      type="button"
      className={`text-btn proposals-button${toggle.open ? ' on' : ''}`}
      aria-label={`Proposals, ${waiting} waiting`}
      aria-expanded={toggle.open}
      aria-controls={toggle.open ? toggle.panelId : undefined}
      onMouseDown={(e) => e.preventDefault()}
      onClick={toggle.onToggle}
    >
      Proposals
      <span className="proposals-count" aria-hidden="true">
        {waiting}
      </span>
    </button>
  )
}

/**
 * `nameNew`: a new board of a folder (B4), whose name is selected and ready to type once it has opened.
 * `folder`: the folder the board is kept in, with its key; null for this browser's storage, and for a tab
 * that could not reach Yuriful as it started (B18). `agents`: the connected agents of the live link, only in a folder (V1).
 * `waiting`: the proposals waiting on the folder's boards (T63). `proposals`: the Proposals button, only in a folder (T53), and
 * `proposalsButton` its element, which Escape in the panel gives the focus to (T54).
 */
export function Header({
  editor,
  nameNew = false,
  folder = null,
  agents = null,
  waiting = null,
  proposals = null,
  proposalsButton,
  stash,
  agentInbox,
  versions,
}: {
  editor: Editor | null
  nameNew?: boolean
  folder?: { vault?: string } | null
  agents?: LiveAgents | null
  waiting?: BoardsWaiting | null
  proposals?: ProposalsToggle | null
  stash?: { open: boolean; toggle: () => void }
  agentInbox?: AgentInboxProps
  versions?: () => void
  proposalsButton?: RefObject<HTMLButtonElement | null>
}) {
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
        {boardMenu && stash && <StashToggle {...stash} />}
        {boardMenu && versions && <button type="button" className="text-btn versions-toggle" onClick={() => versions()}
          disabled={!state?.ready || state.gesturing || state.cropping} aria-label="Versions" aria-haspopup="dialog" title="Versions">
          <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M2 3v5h5M2.5 8a7.6 7.6 0 1 1 .8 6M10 6v4l3 2"/>
          </svg><span>Versions</span>
        </button>}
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
        {boardMenu && <BoardMenu vault={folder.vault} title={title} disabled={!!state && (state.editingText || state.cropping)} waiting={waiting} />}
      </div>
      <div className="save-area">
        {editor && folder !== null && proposals && proposalsButton && <ProposalsButton editor={editor} toggle={proposals} button={proposalsButton} />}
        {editor && state?.ready && <AppearanceMenu editor={editor} appearance={state.appearance} disabled={boardLocked(state)} />}
        <CanvasOptionsMenu editor={editor} />
        <ThemeSwitcher />
        {boardMenu && <AgentInbox {...agentInbox} vault={folder.vault} />}
        {agents && <AgentStatus live={agents} />}
        <div className={`save-status tone-${status.tone}`} role="status" aria-live="polite" title={status.detail ?? status.label}>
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
