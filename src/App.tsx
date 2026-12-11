import { useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { AssetCache } from './editor/assets.ts'
import { Editor } from './editor/Editor.ts'
import { DEFAULT_BOARD_STYLE } from './model/appearance.ts'
import { addressOf, placeOf } from './model/boardAddress.ts'
import { idOfHash } from './model/boardSearch.ts'
import { browserMemory } from './persistence/boardMemory.ts'
import { chooseStore } from './persistence/chooseStore.ts'
import { startLiveLink } from './persistence/liveClient.ts'
import type { LiveAgents } from './persistence/liveClient.ts'
import type { StoreChoice } from './persistence/chooseStore.ts'
import { BoardList } from './ui/BoardList.tsx'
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
  const state = useEditorState(editor)

  useEffect(() => {
    const el = host.current
    if (!el) return
    let ed: Editor | null = null
    let gone = false
    let onHash: (() => void) | null = null
    let link: { close(): void } | null = null
    /** The board the tab has open, once it has a file (a new board has none until its first save). */
    let board: { id: string; file: string } | null = null
    // Started on a folder, the address says which board, or the list (step 3c); the browser's own storage ignores it.
    const place = placeOf(window.location.pathname)
    const target = idOfHash(window.location.hash)
    // Where the board is kept is asked once, before anything is opened (a vault, or this browser).
    void chooseStore({
      place,
      memory: browserMemory,
      onBoard: (opened) => {
        board = { id: opened.id, file: opened.file }
        if (!gone) replaceAddress(addressOf(opened.file))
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
        const live = startLiveLink({
          ...(choice.vault !== undefined && { vault: choice.vault }),
          tab: {
            board: () => board,
            view: () => opened.liveView(),
            render: (target, labels, width) => opened.renderLivePicture(target, labels, width),
            subscribe: opened.subscribe,
            onNote: (message) => opened.noteEvent(message),
            onProposals: (boardFile) => opened.proposalsChanged(boardFile),
          },
        })
        link = live
        setAgents(live.agents)
      }
      void opened.init(choice.kind !== 'unreachable' && choice.opening ? choice.opening((asset) => assets.load(asset)) : undefined).then(() => {
        // Step 4e (R43): in a folder, a board opened at `…#<id>` brings that card or frame to the middle, selected; then the `#…` goes, in place.
        // The same when only the `#…` changes under an open board, which does not load the page again.
        if (gone || choice.kind !== 'vault') return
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
      ed?.dispose()
      setEditor(null)
    }
  }, [])

  if (list) return 'failed' in list ? <BoardList failed /> : <BoardList folder={list.folder} vault={list.vault} rows={list.rows} deleted={list.deleted} missing={list.missing} />

  const style = state?.appearance.style ?? DEFAULT_BOARD_STYLE
  // Patterns move and scale with the canvas so the workspace feels like one surface.
  const vp = state?.viewport ?? { zoom: 1, panX: 0, panY: 0 }
  let gap = 24 * vp.zoom
  while (gap < 14) gap *= 2
  const origin = vp.panX % gap
  const originY = vp.panY % gap

  return (
    <div className="app">
      <Header editor={editor} nameNew={nameNew} folder={folder} agents={agents} />
      <main
        className={`workspace${state?.handActive ? ' is-hand' : ''}`}
        data-board-pattern={style.pattern}
        style={{
          backgroundColor: style.background,
          backgroundSize: `${gap}px ${gap}px`,
          backgroundPosition: `${origin}px ${originY}px`,
          '--board-pattern-color': style.patternColor,
        } as CSSProperties}
      >
        <div ref={host} className="canvas-host" />
        {editor && <Overlays editor={editor} />}
      </main>
    </div>
  )
}
