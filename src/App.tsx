import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { CSSProperties } from 'react'
import { AssetCache } from './editor/assets.ts'
import { Editor } from './editor/Editor.ts'
import { isDarkHexColor, studioThemeById } from './model/studioThemes.ts'
import { studioTheme } from './persistence/themeStore.ts'
import { addressOf, placeOf } from './model/boardAddress.ts'
import { idOfHash } from './model/boardSearch.ts'
import { browserMemory } from './persistence/boardMemory.ts'
import { chooseStore } from './persistence/chooseStore.ts'
import { startLiveLink } from './persistence/liveClient.ts'
import type { LiveAgents } from './persistence/liveClient.ts'
import type { StoreChoice } from './persistence/chooseStore.ts'
import { BoardList } from './ui/BoardList.tsx'
import { createBoardsWaiting } from './ui/boardsWaiting.ts'
import type { BoardsWaiting } from './ui/boardsWaiting.ts'
import { Stash } from './ui/Inbox.tsx'
import type { InboxProps } from './ui/Inbox.tsx'
import { VAULT_HEADER } from './persistence/vaultApi.ts'
import { Header } from './ui/Header.tsx'
import { Overlays } from './ui/Overlays.tsx'
import { replaceAddress } from './ui/pageAddress.ts'
import { useEditorState } from './ui/useEditorState.ts'

type ListView = Extract<StoreChoice, { kind: 'list' }> | { kind: 'list'; failed: true }

export default function App() {
  const host = useRef<HTMLDivElement>(null)
  const [editor, setEditor] = useState<Editor | null>(null)
  const [list, setList] = useState<ListView | null>(null)
  const [nameNew, setNameNew] = useState(false)
  // B18: the menu in the header is there only for a board kept in a folder; this is that folder's key.
  const [folder, setFolder] = useState<{ vault?: string } | null>(null)
  // Slice 6 plan, L8 and L9: the connected agents, told by the live link of a board kept in a folder.
  const [agents, setAgents] = useState<LiveAgents | null>(null)
  // T63: the proposals waiting on the folder's boards, for the dot on the Boards button.
  const [waiting, setWaiting] = useState<BoardsWaiting | null>(null)
  // T53, T54, T64: whether the proposals panel is open, for this page only.
  const [requestBoard, setRequestBoard] = useState<{ id: string; file: string } | null>(null)
  const [requestRevision, setRequestRevision] = useState(0)
  const [versions, setVersions] = useState<{ ids: string[]; selection: string[] } | null>(null)
  const openVersions = (ids: string[] = []) => {
    if (!editor || !requestBoard) return
    setVersions({ ids, selection: editor.annotationSelection() })
  }
  const [stashOpen, setStashOpen] = useState(false)
  const [stashSignal, setStashSignal] = useState(0)
  const [agentInboxSignal, setAgentInboxSignal] = useState(0)
  const [proposalsOpen, setProposalsOpen] = useState(false)
  const [focusButton, setFocusButton] = useState(0)
  const proposalsButton = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const state = useEditorState(editor)
  const activeTheme = studioThemeById(useSyncExternalStore(studioTheme.subscribe, studioTheme.get).resolved)
  // Whether the backdrop on screen is dark: the board's own appearance wins over the theme's canvas.
  const canvasDark = isDarkHexColor(state?.appearance.style?.background ?? activeTheme.canvas.background)
  useEffect(() => {
    editor?.setStudioTheme(activeTheme, canvasDark)
  }, [editor, activeTheme, canvasDark])

  const closeStash = useCallback(() => setStashOpen(false), [])
  const place = useCallback<InboxProps['place']>(async (item, client, fetchVideo) => {
    if (!folder || !editor) return 'Open a board to place this.'
    try {
      return await editor.placeCapture(item, client, async () => {
        const response = await fetch('/api/stash/image/' + encodeURIComponent(item.id), { headers: folder.vault ? { [VAULT_HEADER]: folder.vault } : {} })
        if (!response.ok) throw Error()
        return response.blob()
      }, fetchVideo)
    } catch {
      if (item.video) return 'Could not open this video. Check that it plays in your browser and try again.'
      return 'Could not open this picture. Check the file in assets and try again.'
    }
  }, [editor, folder])
  const placed = useMemo(() => new Set(state?.layers.map(layer => layer.id)), [state?.layers])
  const onToggle = useCallback(() => setProposalsOpen((open) => !open), [])
  const proposals = useMemo(() => ({ open: proposalsOpen, panelId, onToggle }), [proposalsOpen, panelId, onToggle])
  const panel = useMemo(
    () => ({
      id: panelId,
      onClose: (focus: boolean) => {
        setProposalsOpen(false)
        if (focus) setFocusButton((n) => n + 1)
      },
    }),
    [panelId],
  )
  // T54: Escape closed the panel: the focus goes to its button, or, when the button went with it (nothing waits),
  // to the Boards button or another of the header's, never to nothing.
  useLayoutEffect(() => {
    if (focusButton === 0) return
    const fallback = document.querySelector<HTMLElement>('.header .board-menu-button:not(:disabled)') ?? document.querySelector<HTMLElement>('.header button:not(:disabled)')
    ;(proposalsButton.current ?? fallback)?.focus()
  }, [focusButton])

  useEffect(() => {
    const el = host.current
    if (!el) return
    let ed: Editor | null = null
    let gone = false
    let onHash: (() => void) | null = null
    let link: { close(): void } | null = null
    let boards: BoardsWaiting | null = null
    /** The board the tab has open, once it has a file (a new board has none until its first save). */
    let board: { id: string; file: string } | null = null
    // Started on a folder, the address says which board, or the list (step 3c); the browser's own storage ignores it.
    const place = placeOf(window.location.pathname)
    const target = idOfHash(window.location.hash)
    const showProposals = new URLSearchParams(window.location.search).get('proposals') === '1'
    const refreshAgentInbox = () => {
      if (!gone) setAgentInboxSignal(n => n + 1)
    }
    // Where the board is kept is asked once, before anything is opened (a vault, or this browser).
    void chooseStore({
      place,
      memory: browserMemory,
      onBoard: (opened) => {
        board = { id: opened.id, file: opened.file }
        if (!gone) {
          setRequestBoard(board)
          replaceAddress(addressOf(opened.file))
        }
      },
    }).then((choice) => {
      if (gone) return
      if ((choice.kind === 'vault' || choice.kind === 'list') && choice.address) replaceAddress(choice.address)
      if (choice.kind === 'list') return setList(choice)
      // B15: the list page says Yuriful cannot be reached, as a board does when it first opens.
      if (choice.kind === 'unreachable' && place.kind === 'list') return setList({ kind: 'list', failed: true })
      // One image cache: the first copy decodes the browser's images in it, and the editor shows them from it.
      const assets = new AssetCache()
      const opened = new Editor(el, choice.store, assets, undefined, { place: choice.kind === 'vault' ? choice.folder : undefined })
      ed = opened
      setEditor(ed)
      setNameNew(choice.kind === 'vault' && choice.isNew === true)
      setFolder(choice.kind === 'vault' ? { ...(choice.vault !== undefined && { vault: choice.vault }) } : null)
      // L8: only a board kept in a folder has a live link; the browser's own storage never opens one.
      if (choice.kind === 'vault') {
        const asking = createBoardsWaiting(choice.vault)
        boards = asking
        setWaiting(asking)
        const live = startLiveLink({
          ...(choice.vault !== undefined && { vault: choice.vault }),
          tab: {
            board: () => board,
            view: () => opened.liveView(),
            render: (target, labels, width) => opened.renderLivePicture(target, labels, width),
            subscribe: opened.subscribe,
            onNote: (message) => opened.noteEvent(message),
            onBoard: (message) => opened.externalBoardChanged(message),
            onBack: () => opened.lookForNewerBoard(),
            onInbox: () => {
              if (!gone) setStashSignal(n => n + 1)
            },
            onAgentInbox: refreshAgentInbox,
            onRequests: (file) => {
              refreshAgentInbox()
              if (!gone && board?.file === file) setRequestRevision(n => n + 1)
            },
            onProposals: (boardFile) => {
              refreshAgentInbox()
              opened.proposalsChanged(boardFile)
              // T63: another board's proposals changed: the Boards list is asked again for the dot.
              if (boardFile !== board?.file) asking.ask()
            },
          },
        })
        link = live
        setAgents(live.agents)
      }
      void opened.init(choice.kind !== 'unreachable' && choice.opening ? choice.opening((asset) => assets.decode(asset)) : undefined).then(() => {
        // Step 4e (R43): in a folder, a board opened at `…#<id>` brings that card or frame to the middle, selected; then the `#…` goes, in place.
        // The same when only the `#…` changes under an open board, which does not load the page again.
        if (gone || choice.kind !== 'vault') return
        if (showProposals) {
          setProposalsOpen(true)
          const url = new URL(window.location.href)
          url.searchParams.delete('proposals')
          window.history.replaceState(window.history.state, '', url)
        }
        boards?.ask() // T63: the Boards list, once the board has loaded
        const reveal = async (id: string | null) => {
          if (id !== null) await opened.openAt(id)
          if (!gone && window.location.hash) window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}`)
        }
        void reveal(target)
        onHash = () => void reveal(idOfHash(window.location.hash))
        window.addEventListener('hashchange', onHash)
      })
    })
    return () => {
      gone = true
      if (onHash) window.removeEventListener('hashchange', onHash)
      link?.close()
      setAgents(null)
      setWaiting(null)
      ed?.dispose()
      setEditor(null)
    }
  }, [])

  if (list) return 'failed' in list ? <BoardList failed /> : <BoardList folder={list.folder} vault={list.vault} rows={list.rows} deleted={list.deleted} missing={list.missing} />

  // A board's own appearance wins; a board that keeps the default one shows the theme's canvas.
  const style = state?.appearance.style ?? activeTheme.canvas
  // Patterns move and scale with the canvas so the workspace feels like one surface.
  const vp = state?.viewport ?? { zoom: 1, panX: 0, panY: 0 }
  let gap = 24 * vp.zoom
  while (gap < 14) gap *= 2
  const origin = vp.panX % gap
  const originY = vp.panY % gap

  return (
    <div className="app">
      <Header editor={editor} versions={requestBoard ? openVersions : undefined}
        stash={{ open: stashOpen, toggle: () => setStashOpen(open => !open) }}
        agentInbox={{
          signal: agentInboxSignal, currentBoardFile: requestBoard?.file,
          onOpenProposals: () => setProposalsOpen(true),
          onJumpToItem: id => void editor?.openAt(id),
        }}
        nameNew={nameNew} folder={folder} agents={agents} waiting={waiting}
        proposals={folder !== null ? proposals : null} proposalsButton={proposalsButton}
      />
      <main
        className={`workspace${state?.handActive ? ' is-hand' : ''}`}
        data-board-pattern={style.pattern}
        data-canvas-dark={canvasDark ? 'true' : undefined}
        style={{
          backgroundColor: style.background,
          backgroundSize: `${gap}px ${gap}px`,
          backgroundPosition: `${origin}px ${originY}px`,
          '--board-pattern-color': style.patternColor,
        } as CSSProperties}
      >
        <div ref={host} className="canvas-host" />
        {folder && state && <Stash open={stashOpen} inboxSignal={stashSignal}
          vault={folder.vault} onClose={closeStash} placed={placed} board={requestBoard?.id}
          canPlace={state.ready && state.readOnly === null && !state.cropping && !state.gesturing}
          place={place} preview={at => editor?.previewFileDrop(at)}
        />}
        {editor && <Overlays editor={editor} requests={folder && requestBoard ? { ...requestBoard, ...folder, revision: requestRevision, openProposal: () => setProposalsOpen(true), versions, openVersions, closeVersions: () => setVersions(null) } : null} proposals={folder !== null && proposalsOpen ? panel : null} />}
      </main>
    </div>
  )
}
