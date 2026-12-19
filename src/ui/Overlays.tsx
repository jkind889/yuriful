import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { boardLocked, Editor } from '../editor/Editor.ts'
import { Annotations } from './Annotations.tsx'
import type { AnnotationHandle, RequestBoard } from './Annotations.tsx'
import { HistoryControls, ZoomControls } from './Controls.tsx'
import { BoardMap } from './BoardMap.tsx'
import { CloseIcon } from './icons.tsx'
import { guardDescriptionDrafts, ImageDetailsPanel } from './ImageDetails.tsx'
import { Inspector } from './Inspector.tsx'
import { LayerPanel } from './LayerPanel.tsx'
import { NotePicker } from './NotePicker.tsx'
import { ProposalPanel } from './ProposalPanel.tsx'
import { Toolbar, toolbarOrientation } from './Toolbar.tsx'
import { VideoControls } from './VideoControls.tsx'
import { isVideoMime } from '../model/types.ts'
import { isRightSidebarDocked } from '../model/workspaceLayout.ts'
import type { PanelPlacement, WorkspacePanelId } from '../model/workspaceLayout.ts'
import { BOARD_DELETED_MESSAGE } from '../persistence/boardStore.ts'
import { workspaceLayout } from '../persistence/layoutStore.ts'
import { studioTheme } from '../persistence/themeStore.ts'
import { DockToggleButton, FloatPanel, usePanelDrag, useWorkspaceSize } from './workspaceDock.tsx'
import { useEditorState } from './useEditorState.ts'
import { useVaultLinks } from './VaultLinks.tsx'

const MEDIA_ACCEPT = 'image/*,video/mp4,video/webm'

/**
 * One file input serves Add (several images or videos) and Replace image (one file, for the image
 * that was selected when the button was pressed). The input itself remembers which.
 */
function setPickerMode(input: HTMLInputElement | null, replaceFor: string | null) {
  if (!input) return
  input.multiple = replaceFor === null
  input.accept = replaceFor === null ? MEDIA_ACCEPT : 'image/*'
  if (replaceFor === null) delete input.dataset.replaceFor
  else input.dataset.replaceFor = replaceFor
}

/** B32, step 3c-2 point 10: the sentence of a deleted board, its words "board list" a link to the list. */
function DeletedSentence() {
  const words = 'board list'
  const at = BOARD_DELETED_MESSAGE.indexOf(words)
  return (
    <>
      {BOARD_DELETED_MESSAGE.slice(0, at)}
      <a className="banner-link" href="/boards">
        {words}
      </a>
      {BOARD_DELETED_MESSAGE.slice(at + words.length)}
    </>
  )
}

/** The container an inspector or layer list sits in, by its placement. `stack` is the theme's own right-hand column. */
type SideSlot = 'dock-right' | 'dock-left' | 'stack' | 'stack-left' | 'float'
const sideSlot = (p: PanelPlacement): SideSlot =>
  p.zone === 'dock-right' ? 'dock-right' : p.zone === 'dock-left' ? 'dock-left' : p.zone === 'float-left' ? 'stack-left' : p.zone === 'float' ? 'float' : 'stack'

/**
 * Everything floating over the canvas, plus the file input and drop target. `proposals`: the proposals panel
 * when it is open (T54), with its id and what closes it.
 */
export function Overlays({ editor, requests = null, proposals = null }: { editor: Editor; requests?: RequestBoard | null; proposals?: { id: string; onClose: (focusButton: boolean) => void } | null }) {
  const state = useEditorState(editor)
  const annotations = useRef<AnnotationHandle>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLDivElement>(null)
  // Whether the layer list is expanded. Kept here, for this session only, so that it survives
  // the list becoming empty (which unmounts the panel) and filling again.
  const [layersOpen, setLayersOpen] = useState(true)
  const toggleLayers = useCallback(() => setLayersOpen((v) => !v), [])
  // Image details (Slice 11): the image it was opened for, on a saved folder board. It stays with that image.
  const hasFolder = !!requests
  useEffect(() => hasFolder ? guardDescriptionDrafts() : undefined, [hasFolder])
  const [detailsFor, setDetailsFor] = useState<string | null>(null)
  // Slice 14: links across the vault, on a saved folder board only.
  const links = useVaultLinks(editor, state, requests)
  // Where the panels sit (kept on this device), and moving them by their grips.
  const layout = useSyncExternalStore(workspaceLayout.subscribe, workspaceLayout.get)
  const { resolved } = useSyncExternalStore(studioTheme.subscribe, studioTheme.get)
  const workspace = useWorkspaceSize(root)
  const drag = usePanelDrag(root)
  const toolsOverride = layout.tools.zone === 'float' ? layout.tools.orientation : undefined
  const toolsAcross = toolbarOrientation(layout.tools.zone, toolsOverride, resolved) === 'horizontal'
  const { handle, headerDrag } = drag
  const handles = useMemo(
    () => ({
      tools: handle('tools', 'Tools', toolsAcross ? 'tall' : 'wide'),
      inspector: handle('inspector', 'Inspector', 'tall'),
      layers: handle('layers', 'Layers', 'tall'),
      history: handle('history', 'History', 'tall'),
      zoom: handle('zoom', 'Zoom', 'tall'),
    }),
    [handle, toolsAcross],
  )
  const inspectorHeaderDrag = useMemo(() => headerDrag('inspector'), [headerDrag])
  const layersHeaderDrag = useMemo(() => headerDrag('layers'), [headerDrag])
  const docked = isRightSidebarDocked(layout)
  const dockButton = useMemo(() => <DockToggleButton docked={docked} />, [docked])

  useEffect(() => {
    editor.setImagePicker(() => {
      setPickerMode(fileInput.current, null) // the `i` shortcut always adds
      fileInput.current?.click()
    })
    return () => editor.setImagePicker(null)
  }, [editor])

  // The overlay layer is click-through, so drag/drop listens on the workspace itself.
  useEffect(() => {
    const target = root.current?.parentElement
    if (!target) return
    let depth = 0
    const preview = (e: DragEvent) => {
      // File names are protected until drop, but MIME types are usually available.
      const items = Array.from(e.dataTransfer?.items ?? []).filter((item) => item.kind === 'file')
      editor.previewFileDrop(items.length === 0 || items.some((item) => item.type === '' || item.type.startsWith('image/') || isVideoMime(item.type)) ? e : undefined)
    }
    const clear = () => {
      depth = 0
      editor.previewFileDrop()
    }
    const clearOnEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') clear()
    }
    const clearOnWindowLeave = (e: DragEvent) => {
      if (e.relatedTarget === null && (e.target === window || e.target === document.documentElement)) clear()
    }
    const onEnter = (e: DragEvent) => {
      if (!Editor.hasFiles(e.dataTransfer)) return
      e.preventDefault()
      depth++
      preview(e) // a read-only board shows no marker; the drop itself explains why
    }
    const onOver = (e: DragEvent) => {
      if (!Editor.hasFiles(e.dataTransfer)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
      preview(e)
    }
    const onLeave = (e: DragEvent) => {
      if (!Editor.hasFiles(e.dataTransfer)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) clear()
    }
    const onDrop = (e: DragEvent) => {
      if (!Editor.hasFiles(e.dataTransfer)) return
      e.preventDefault()
      clear()
      const files = Array.from(e.dataTransfer?.files ?? [])
      void editor.addImageFiles(files, { clientX: e.clientX, clientY: e.clientY })
    }
    target.addEventListener('dragenter', onEnter)
    target.addEventListener('dragover', onOver)
    target.addEventListener('dragleave', onLeave)
    target.addEventListener('drop', onDrop)
    window.addEventListener('dragend', clear)
    window.addEventListener('drop', clear)
    window.addEventListener('blur', clear)
    window.addEventListener('keydown', clearOnEscape, true)
    window.addEventListener('dragleave', clearOnWindowLeave)
    return () => {
      target.removeEventListener('dragenter', onEnter)
      target.removeEventListener('dragover', onOver)
      target.removeEventListener('dragleave', onLeave)
      target.removeEventListener('drop', onDrop)
      window.removeEventListener('dragend', clear)
      window.removeEventListener('drop', clear)
      window.removeEventListener('blur', clear)
      window.removeEventListener('keydown', clearOnEscape, true)
      window.removeEventListener('dragleave', clearOnWindowLeave)
    }
  }, [editor])

  useEffect(() => {
    const input = fileInput.current
    if (!input) return
    // The dialog was closed without a file: nothing happens, and the next pick adds again.
    const onCancel = () => setPickerMode(input, null)
    input.addEventListener('cancel', onCancel)
    return () => input.removeEventListener('cancel', onCancel)
  }, [])
  const openPicker = () => {
    editor.applyCrop() // like every command: an open crop is applied first
    setPickerMode(fileInput.current, null)
    fileInput.current?.click()
  }
  const openReplace = () => {
    const target = editor.replaceTarget() // leaves the current edit and fixes the target now
    if (!target) return
    setPickerMode(fileInput.current, target)
    fileInput.current?.click()
  }
  const readOnly = state?.readOnly ?? null
  const locked = !!state && boardLocked(state)
  const offer = state?.copyOffer ?? null
  const showEmpty = !!state && state.ready && readOnly === null && state.objectCount === 0 && !state.editingText && state.tool !== 'frame' && state.tool !== 'wire'
  const notice = state?.notice ?? null
  const selectedImage = state?.selection?.kind === 'image' ? (state.layers.find((l) => l.selected && l.kind === 'image')?.id ?? null) : null
  const detailsLayer = detailsFor !== null && requests ? state?.layers.find((l) => l.id === detailsFor && l.kind === 'image') : undefined
  const detailsAsset = detailsLayer ? editor.pinImageRecord(detailsLayer.id)?.assetId : undefined
  const detailsTarget = detailsLayer && detailsAsset ? { id: detailsLayer.id, asset: detailsAsset, name: detailsLayer.label } : null
  // The image went (deleted, or the board stopped being a saved folder board): the panel closes for good.
  const detailsGone = detailsFor !== null && !!state?.ready && !detailsTarget
  if (detailsGone) setDetailsFor(null)
  const toggleDetails = selectedImage !== null && requests ? () => setDetailsFor((open) => (open === selectedImage ? null : selectedImage)) : undefined

  /** A panel let go away from every zone sits in a float wrapper of its own; elsewhere it stays as it is. */
  const floatable = (panel: WorkspacePanelId, node: ReactNode, key?: string) => {
    const at = layout[panel]
    if (at.zone !== 'float') return node
    return (
      <FloatPanel key={key} panel={panel} x={at.x} y={at.y} workspace={workspace}>
        {node}
      </FloatPanel>
    )
  }
  const inspectorSlot = sideSlot(layout.inspector)
  const layersSlot = sideSlot(layout.layers)
  const showInspector = !!state?.ready && !!state.selection
  const showLayers = !!state?.ready && state.layers.length > 0
  const layersFirst = layout.sideOrder[0] === 'layers'
  const sharedColumn = showInspector && showLayers && inspectorSlot === layersSlot && inspectorSlot !== 'float'
  // One dock button per shared column, always on whichever panel sits on top.
  const inspectorDock = sharedColumn && layersFirst ? undefined : dockButton
  const layersDock = sharedColumn && !layersFirst ? undefined : dockButton
  const inspectorEl =
    state?.ready && state.selection ? (
      <Inspector
        key="inspector"
        editor={editor}
        selection={state.selection}
        cropping={state.cropping}
        onReplace={openReplace}
        annotate={(mode) => annotations.current?.begin(mode)}
        canAsk={!!requests && !locked && !state.gesturing}
        frames={state.frameDestinations}
        onDetails={toggleDetails}
        detailsOpen={detailsFor !== null && detailsFor === selectedImage}
        linkedFrom={links.linkedFrom}
        dragHandle={handles.inspector}
        dockAction={inspectorDock}
        onHeaderDragStart={inspectorHeaderDrag}
      />
    ) : null
  const layersEl =
    state?.ready && showLayers ? (
      <LayerPanel
        key="layers"
        editor={editor}
        layers={state.layers}
        readOnly={locked}
        open={layersOpen}
        onToggleOpen={toggleLayers}
        dragHandle={handles.layers}
        dockAction={layersDock}
        onHeaderDragStart={layersHeaderDrag}
      />
    ) : null
  const side = { right: [] as ReactNode[], left: [] as ReactNode[], stack: [] as ReactNode[], stackLeft: [] as ReactNode[], float: [] as ReactNode[] }
  const into = (slot: SideSlot, panel: 'inspector' | 'layers', el: ReactNode) => {
    if (!el) return
    if (slot === 'dock-right') side.right.push(el)
    else if (slot === 'dock-left') side.left.push(el)
    else if (slot === 'stack-left') side.stackLeft.push(el)
    else if (slot === 'float') side.float.push(floatable(panel, el, `float-${panel}`))
    else side.stack.push(el)
  }
  for (const panel of layout.sideOrder) {
    if (panel === 'inspector') into(inspectorSlot, 'inspector', inspectorEl)
    else into(layersSlot, 'layers', layersEl)
  }
  const sideOrderAttr = layersFirst ? 'layers-first' : undefined
  const hasDockRight = side.right.length > 0
  const hasDockLeft = side.left.length > 0

  return (
    <div
      className="overlays"
      ref={root}
      data-dock-right={hasDockRight ? 'true' : undefined}
      data-dock-left={hasDockLeft ? 'true' : undefined}
      data-tools-zone={layout.tools.zone}
      data-dragging-panel={drag.active?.panel}
      // Mouse clicks on buttons must not steal focus, otherwise Space (hold to pan)
      // and the letter shortcuts would act on the last-clicked button. Keyboard
      // users still reach every button with Tab.
      onMouseDown={(e) => {
        if ((e.target as HTMLElement).closest('button')) e.preventDefault()
      }}
    >
      <input
        ref={fileInput}
        type="file"
        accept={MEDIA_ACCEPT}
        multiple
        hidden
        data-testid="image-input"
        aria-label="Choose images or videos to add"
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? [])
          e.currentTarget.value = ''
          const target = e.currentTarget.dataset.replaceFor
          setPickerMode(e.currentTarget, null)
          if (target !== undefined) {
            if (files[0]) void editor.replaceImageFile(target, files[0])
          } else if (files.length > 0) void editor.addImageFiles(files)
        }}
      />

      {state?.ready && state.videoOverlay && <VideoControls editor={editor} overlay={state.videoOverlay} />}
      {state?.ready && <Annotations ref={annotations} editor={editor} state={state} board={requests} />}
      {/* First of the panels in the keyboard order, so Tab from the Proposals button reaches it soon (T54). */}
      {state && proposals && (
        <ProposalPanel boardFile={requests?.file} openVersions={requests?.openVersions} editor={editor} state={state} id={proposals.id} onClose={proposals.onClose} />
      )}

      {readOnly !== null && (
        <div className="readonly-banner" role="status" data-testid="readonly-banner">
          <strong>Read-only</strong>
          <span>{readOnly === BOARD_DELETED_MESSAGE ? <DeletedSentence /> : readOnly}</span>
          {state?.reloadSuggested && (
            <button type="button" className="text-btn banner-btn" onClick={() => window.location.reload()}>
              Reload
            </button>
          )}
        </div>
      )}

      {offer && (
        // 2f: in the place of the read-only sentence, which never shows with it.
        <div className="readonly-banner offer-banner" role="status" data-testid="copy-offer">
          <span>{offer.message}</span>
          <button type="button" className="text-btn banner-btn offer-copy" disabled={offer.copying} onClick={() => void editor.copyOffered()}>
            Copy it here too
          </button>
          <button type="button" className="text-btn banner-btn" disabled={offer.copying} onClick={() => editor.closeCopyOffer()}>
            Close
          </button>
        </div>
      )}

      {state?.ready && floatable('tools', <Toolbar editor={editor} state={state} onAddImage={openPicker} dragHandle={handles.tools} zone={layout.tools.zone} orientationOverride={toolsOverride} />)}
      {state?.ready && state.notePicker && !locked && <NotePicker key={state.notePicker} editor={editor} mode={state.notePicker} />}
      {state?.ready && floatable('history', <HistoryControls editor={editor} state={state} dragHandle={handles.history} cornerZone={layout.history.zone} />)}
      {state?.ready && <BoardMap editor={editor} state={state} />}
      {state?.ready && floatable('zoom', <ZoomControls editor={editor} state={state} dragHandle={handles.zoom} cornerZone={layout.zoom.zone} />)}
      {state?.ready && side.left.length > 0 && <div className="dock-column dock-left" data-side-order={sideOrderAttr}>{side.left}</div>}
      {state?.ready && side.right.length > 0 && <div className="dock-column dock-right" data-side-order={sideOrderAttr}>{side.right}</div>}
      {state?.ready && (
        // The inspector and layer list share one column (in either vertical order), so they never overlap.
        <div className="side-stack" data-side-order={sideOrderAttr}>{side.stack}</div>
      )}
      {state?.ready && side.stackLeft.length > 0 && <div className="side-stack side-stack-left" data-side-order={sideOrderAttr}>{side.stackLeft}</div>}
      {state?.ready && side.float}
      {drag.preview}

      {state?.ready && requests && detailsTarget && (
        <ImageDetailsPanel
          key={`${detailsTarget.id}\n${detailsTarget.asset}`}
          target={detailsTarget}
          board={requests.file}
          {...(requests.vault !== undefined && { vault: requests.vault })}
          editable={readOnly === null}
          beside={!!proposals}
          onClose={() => setDetailsFor(null)}
        />
      )}

      {links.overlay}

      {showEmpty && (
        <div className="empty-state">
          <h1>A place for your references.</h1>
          <p>Drop an image or add a thought.</p>
          <div className="empty-actions">
            <button type="button" className="primary-btn" disabled={locked} onClick={openPicker}>
              Add image
            </button>
            <button type="button" className="secondary-btn" disabled={locked} onClick={() => editor.addText()}>
              Add text
            </button>
          </div>
        </div>
      )}

      {notice && (
        <div className={`toast toast-${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
          <span>{notice.message}</span>
          {notice.undo && (
            <button type="button" className="text-btn toast-action" onClick={() => editor.undo()}>
              Undo
            </button>
          )}
          <button type="button" className="toast-close" aria-label="Dismiss message" onClick={() => editor.dismissNotice()}>
            <CloseIcon />
          </button>
        </div>
      )}
    </div>
  )
}
