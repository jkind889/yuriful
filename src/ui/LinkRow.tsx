import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from '../editor/Editor.ts'
import type { FrameDestination } from '../model/frameDestinations.ts'
import { FrameSearch } from './FrameNavigation.tsx'
import { useHeldKeyGuard } from './heldKey.ts'

/**
 * Links to frames for the one selected text (rules L14 to L17): Link to frame… (a picker, also on
 * Ctrl/Cmd+K), a button per linked frame that jumps to it, and Remove link. The buttons never take
 * the keyboard; the picker's search field does, like the Font size field, and gives it back to the
 * text being edited, with its range, when the picker closes.
 *
 * The picker floats beside the panel, not inside it: the panel scrolls inside itself when it does
 * not fit above the layer list, and a picker at its end opened out of sight with the keyboard in
 * it. Beside the panel it is always in view and opening it moves nothing (a layer row stays under
 * the pointer that is about to press it).
 */
export function LinkRow({ editor, links, canLink, frames, locked }: {
  editor: Editor
  links: readonly string[]
  canLink: boolean
  frames: readonly FrameDestination[]
  locked: boolean
}) {
  const [picking, setPicking] = useState(false)
  /** The column the panel sits in: the picker is placed against it (see `.side-stack > .link-picker`). */
  const [column, setColumn] = useState<Element | null>(null)
  const wrapper = useRef<HTMLDivElement>(null)
  const picker = useRef<HTMLDivElement>(null)
  const id = useId()
  const enabled = canLink && !locked
  const leaveWith = useHeldKeyGuard()
  const attach = useCallback((el: HTMLDivElement | null) => {
    wrapper.current = el
    setColumn(el?.closest('.side-stack') ?? null)
  }, [])

  useEffect(() => {
    editor.setLinkPicker(() => setPicking(true))
    return () => editor.setLinkPicker(null)
  }, [editor])

  /** The keyboard back to the text being edited, with its range, or simply let go. */
  const close = () => {
    setPicking(false)
    if (!editor.getState().editingText || !editor.focusEditedText()) (document.activeElement as HTMLElement | null)?.blur()
  }

  // A press anywhere outside closes the picker and changes nothing; the press then does what it does.
  useEffect(() => {
    if (!picking) return
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node && !wrapper.current?.contains(e.target) && !picker.current?.contains(e.target)) close()
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  })

  // The picker closes when Link to frame… no longer applies (another selection, a lock).
  if (picking && !enabled) setPicking(false)

  const nameOf = (frame: string) => frames.find((f) => f.id === frame)?.name ?? 'Frame'

  return (
    <div
      ref={attach}
      className="link-row"
      // The picker's keys are its own (it is rendered beside the panel, but its events come up through here).
      onKeyDownCapture={(e) => {
        // Enter chooses, and Esc and Tab close, on the press; the key's repeats while it is held go nowhere
        // (a held Tab would nest the list item the caret is in, or leave the edit).
        if (picking && !e.repeat && (e.key === 'Enter' || e.key === 'Escape' || e.key === 'Tab')) leaveWith(e.key)
      }}
      onKeyDown={(e) => {
        if (!picking) return
        e.stopPropagation() // J, Enter, Esc never reach the board
        if (e.nativeEvent.isComposing || e.altKey) return
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'k') {
          // Ctrl/Cmd+K again closes the picker, and is never the browser's.
          e.preventDefault()
          if (!e.repeat) close()
        } else if ((e.key === 'Escape' || e.key === 'Tab') && !e.ctrlKey && !e.metaKey) {
          // Tab closes it too: it would otherwise leave the picker open with the keyboard nowhere.
          e.preventDefault()
          close()
        }
      }}
      onKeyUp={(e) => {
        if (picking) e.stopPropagation()
      }}
      onPaste={(e) => {
        if (picking) e.stopPropagation()
      }}
    >
      <div className="inspector-row">
        <span id={`${id}-label`}>Link</span>
      </div>
      <div className="link-actions" role="group" aria-labelledby={`${id}-label`}>
        <button
          type="button"
          className="secondary-btn inspector-btn"
          aria-keyshortcuts="Control+K Meta+K"
          aria-expanded={picking}
          title="Link to frame (Ctrl+K)"
          disabled={!enabled}
          onClick={() => (picking ? close() : setPicking(true))}
        >
          Link to frame…
        </button>
        <button type="button" className="secondary-btn inspector-btn" disabled={links.length === 0 || locked} onClick={() => editor.removeTextLink()}>
          Remove link
        </button>
        {links.map((frame) => (
          <button key={frame} type="button" className="secondary-btn inspector-btn link-follow" title={`Go to ${nameOf(frame)}`} onClick={() => editor.followLink(frame)}>
            → {nameOf(frame)}
          </button>
        ))}
      </div>
      {picking && enabled && column && createPortal(
        <div ref={picker} className="link-picker" data-clipboard="own">
          <FrameSearch
            id={`${id}-picker`}
            frames={frames}
            onJump={(frame) => {
              editor.setTextLink(frame)
              close()
            }}
          />
        </div>,
        column,
      )}
    </div>
  )
}
