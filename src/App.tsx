import { useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { AssetCache } from './editor/assets.ts'
import { Editor } from './editor/Editor.ts'
import { DEFAULT_BOARD_STYLE } from './model/appearance.ts'
import { addressOf, placeOf } from './model/boardAddress.ts'
import { browserMemory } from './persistence/boardMemory.ts'
import { chooseStore } from './persistence/chooseStore.ts'
import type { StoreChoice } from './persistence/chooseStore.ts'
import { BoardList } from './ui/BoardList.tsx'
import { Header } from './ui/Header.tsx'
import { Overlays } from './ui/Overlays.tsx'
import { useEditorState } from './ui/useEditorState.ts'

/** Step 3c, point 6: the address changes in place, without a load. */
function replaceAddress(address: string): void {
  if (window.location.pathname !== address) window.history.replaceState(window.history.state, '', address)
}

type ListView = Extract<StoreChoice, { kind: 'list' }> | { kind: 'list'; failed: true }

export default function App() {
  const host = useRef<HTMLDivElement>(null)
  const [editor, setEditor] = useState<Editor | null>(null)
  const [list, setList] = useState<ListView | null>(null)
  const [nameNew, setNameNew] = useState(false)
  // B18: the menu in the header is there only for a board kept in a folder; this is that folder's key.
  const [folder, setFolder] = useState<{ vault?: string } | null>(null)
  const state = useEditorState(editor)

  useEffect(() => {
    const el = host.current
    if (!el) return
    let ed: Editor | null = null
    let gone = false
    // Started on a folder, the address says which board, or the list (step 3c); the browser's own storage ignores it.
    const place = placeOf(window.location.pathname)
    // Where the board is kept is asked once, before anything is opened (a vault, or this browser).
    void chooseStore({ place, memory: browserMemory, onBoard: (board) => !gone && replaceAddress(addressOf(board.file)) }).then((choice) => {
      if (gone) return
      if ((choice.kind === 'vault' || choice.kind === 'list') && choice.address) replaceAddress(choice.address)
      if (choice.kind === 'list') return setList(choice)
      // B15: the list page says Yuriful cannot be reached, as a board does when it first opens.
      if (choice.kind === 'unreachable' && place.kind === 'list') return setList({ kind: 'list', failed: true })
      // One image cache: the first copy decodes the browser's images in it, and the editor shows them from it.
      const assets = new AssetCache()
      ed = new Editor(el, choice.store, assets, undefined, { place: choice.kind === 'vault' ? choice.folder : undefined })
      setEditor(ed)
      setNameNew(choice.kind === 'vault' && choice.isNew === true)
      setFolder(choice.kind === 'vault' ? { ...(choice.vault !== undefined && { vault: choice.vault }) } : null)
      void ed.init(choice.kind !== 'unreachable' && choice.opening ? choice.opening((asset) => assets.load(asset)) : undefined)
    })
    return () => {
      gone = true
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
      <Header editor={editor} nameNew={nameNew} folder={folder} />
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
