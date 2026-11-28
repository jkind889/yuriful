import { useEffect, useLayoutEffect, useRef } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react'
import type { Editor } from '../editor/Editor.ts'
import { MAX_FONT_SIZE, MIN_FONT_SIZE } from '../model/doc.ts'
import { committedFontSize, steppedFontSize } from './fontSizeDraft.ts'

/** The field's own spinner buttons and its right padding, in pixels from its right edge. */
const SPINNER_WIDTH = 28

/**
 * The Font size field (rules F1 to F12). Typing changes only the field: a draft, which may be empty
 * or a partial number. Enter, Tab and the field losing the keyboard any other way commit it once,
 * through `setFontSize`, to the text it was typed for; Esc discards it. ArrowUp and ArrowDown and
 * the spinner apply a step at once. A value that arrives whole, with no key held in the field (a
 * spinner step, a value dropped or pasted from the menu), applies at once like a step. After Enter,
 * or an Esc that discarded a draft, the keyboard goes back to the text being edited, if any, with
 * its caret or range as they were; otherwise the field lets go of it. Esc with nothing typed does
 * nothing.
 */
export function FontSizeField({ editor, id, size, disabled }: { editor: Editor; id: string; size: number; disabled: boolean }) {
  const shown = Math.round(size)
  const input = useRef<HTMLInputElement>(null)
  /** What was shown when the field last showed the text's size (a draft is compared with it). */
  const shownRef = useRef(shown)
  /** A typed draft not yet committed, and the text it was typed for. */
  const draft = useRef<{ target: string | null } | null>(null)
  /** Keys held down in the field: input that comes with none is a value arriving whole. */
  const held = useRef(new Set<string>())
  /** Enter, or an Esc that discarded a draft, is down: the keyboard leaves the field when it is let go. */
  const releasing = useRef<string | null>(null)

  // The field never shows a stale draft: the text's size changed by anything else (Undo, a corner
  // scale, a new selection) or another text is selected, and the field shows the current size.
  useLayoutEffect(() => {
    const el = input.current
    if (!el) return
    const moved = shownRef.current !== shown || (draft.current !== null && draft.current.target !== editor.fontSizeTarget())
    shownRef.current = shown
    if (draft.current !== null && !moved) return
    draft.current = null
    if (el.value !== String(shown)) el.value = String(shown)
  })

  /** Shows the size the selected text really has now. */
  const showCurrent = () => {
    const el = input.current
    const now = editor.getState().selection?.fontSize
    if (el) el.value = String(now === null || now === undefined ? shownRef.current : Math.round(now))
  }

  const apply = (next: number | null, target: string | null) => {
    if (next !== null && next !== shownRef.current) editor.setFontSize(next, target)
    showCurrent()
  }

  const commit = () => {
    const el = input.current
    const d = draft.current
    if (!el || d === null) return // nothing typed: nothing changes (F5)
    draft.current = null
    apply(committedFontSize(el.value, shownRef.current), d.target)
  }

  const discard = () => {
    draft.current = null
    showCurrent()
  }

  /** After Enter, or an Esc that discarded a draft: back to the text being edited, or the field lets go of the keyboard (F8). */
  const release = () => {
    if (!editor.getState().editingText || !editor.focusEditedText()) input.current?.blur()
  }

  // A draft is committed before a press anywhere else does anything (F9): by the browser's own blur
  // the canvas would already have handled the press, and the size could land on another text. The
  // capture phase on the document runs first. Focus then goes wherever the press puts it.
  useEffect(() => {
    const commitPending = (e: PointerEvent) => {
      if (input.current && document.activeElement === input.current && e.target !== input.current) commit()
    }
    document.addEventListener('pointerdown', commitPending, true)
    return () => document.removeEventListener('pointerdown', commitPending, true)
  })

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    held.current.add(e.code || e.key)
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter') {
      // The keyboard goes back on the key's release: a held Enter's repeats stay here and never
      // reach the text as line breaks.
      e.preventDefault()
      commit()
      releasing.current = e.key
    } else if (e.key === 'Escape') {
      // With nothing typed, Esc does nothing and the keyboard stays in the field, as it always did
      // (a held Esc's repeats after a discard land here too, and so never leave the edit).
      if (draft.current === null) return
      e.preventDefault()
      discard()
      releasing.current = e.key
    } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      const target = draft.current?.target ?? editor.fontSizeTarget()
      draft.current = null
      apply(steppedFontSize(e.currentTarget.value, shownRef.current, e.key === 'ArrowUp' ? 1 : -1), target)
    } else if (e.key === 'Tab') {
      commit()
    }
  }

  const onInput = () => {
    if (draft.current === null) draft.current = { target: editor.fontSizeTarget() }
    if (held.current.size === 0) commit() // a spinner step, or a value that arrived whole
  }

  // The spinner on an empty field steps from the text's size, not from the field's minimum.
  const onMouseDown = (e: ReactMouseEvent<HTMLInputElement>) => {
    const el = e.currentTarget
    if (el.value === '' && e.nativeEvent.offsetX >= el.clientWidth - SPINNER_WIDTH) el.value = String(shownRef.current)
  }

  return (
    <input
      id={id}
      ref={input}
      className="number-input"
      type="number"
      inputMode="numeric"
      min={MIN_FONT_SIZE}
      max={MAX_FONT_SIZE}
      step={1}
      disabled={disabled}
      defaultValue={shown}
      onKeyDown={onKeyDown}
      onKeyUp={(e) => {
        held.current.delete(e.code || e.key)
        // macOS sends no keyup for a key let go while Cmd is down: Cmd's own release clears them all.
        if (e.key === 'Meta') held.current.clear()
        if (releasing.current === e.key) {
          releasing.current = null
          release()
        }
      }}
      onInput={onInput}
      onMouseDown={onMouseDown}
      onFocus={() => {
        held.current.clear()
        releasing.current = null
      }}
      onBlur={() => {
        held.current.clear()
        releasing.current = null
        commit()
      }}
    />
  )
}
