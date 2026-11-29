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
 * nothing. A press on the board always takes the keyboard out of the field.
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
  /** The Enter or Esc that took the keyboard out of the field, while it is still held: its repeats go nowhere. */
  const leaving = useRef<string | null>(null)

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
  // capture phase on the document runs first. On a press on the board the field then lets go of
  // the keyboard itself: a press that ends a text edit is kept from the browser, which would leave
  // the keyboard here, and the next Backspace would change this field instead of deleting what was
  // just selected. Anywhere else focus is left as the press leaves it (a panel or toolbar button
  // never takes the keyboard, so it stays here, as before).
  useEffect(() => {
    const leave = (e: PointerEvent) => {
      const el = input.current
      if (!el || document.activeElement !== el || e.target === el) return
      commit()
      if (e.target instanceof Element && e.target.closest('.canvas-host') !== null) el.blur()
    }
    document.addEventListener('pointerdown', leave, true)
    return () => document.removeEventListener('pointerdown', leave, true)
  })

  // The keyboard leaves the field on the key press itself, so that whatever is typed next, even
  // before Enter is let go, goes to the text. The repeats of that same Enter or Esc while it is
  // still held are dropped: they would add line breaks to the text, or leave the edit. Cleared by
  // the key's release, by any other key press and by the window losing focus.
  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      if (leaving.current === null) return
      if (e.repeat && e.key === leaving.current) {
        e.preventDefault()
        e.stopImmediatePropagation()
      } else leaving.current = null
    }
    const onUp = (e: KeyboardEvent) => {
      if (e.key === leaving.current) leaving.current = null
    }
    const clear = () => {
      leaving.current = null
    }
    window.addEventListener('keydown', onDown, true)
    window.addEventListener('keyup', onUp, true)
    window.addEventListener('blur', clear)
    return () => {
      window.removeEventListener('keydown', onDown, true)
      window.removeEventListener('keyup', onUp, true)
      window.removeEventListener('blur', clear)
    }
  }, [])

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    held.current.add(e.code || e.key)
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter') {
      e.preventDefault() // nothing reaches the text that gets the keyboard back
      if (e.repeat) return // held in the field (a click brought the keyboard back here): once is enough
      commit()
      leaving.current = e.key
      release()
    } else if (e.key === 'Escape') {
      // With nothing typed, Esc does nothing and the keyboard stays in the field, as it always did.
      if (draft.current === null) return
      e.preventDefault()
      discard()
      leaving.current = e.key
      release()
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
      }}
      onInput={onInput}
      onMouseDown={onMouseDown}
      onFocus={() => held.current.clear()}
      onBlur={() => {
        held.current.clear()
        commit()
      }}
    />
  )
}
