import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { Editor, NoteSelectionInfo } from '../editor/Editor.ts'
import { lineDiff, noteStem } from '../editor/noteSync.ts'
import { SETTLE_ON_LEAVE } from '../editor/settleOnLeave.ts'

const timeOf = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** N16: Turn into note, and the name field it opens, filled in from the first line (T1). */
function TurnIntoNote({ editor, note }: { editor: Editor; note: NoteSelectionInfo }) {
  const [name, setName] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  const opened = name !== null
  useEffect(() => {
    if (opened) input.current?.select()
  }, [opened])

  const open = async () => {
    setError(null)
    setName(await editor.suggestNoteName())
  }
  const create = async () => {
    if (name === null || busy || name.trim() === '') return
    setBusy(true)
    const why = await editor.turnIntoNote(name)
    setBusy(false)
    if (why) setError(why)
    else setName(null)
  }
  const onKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation()
    if (e.key === 'Enter') void create()
    if (e.key === 'Escape') {
      setName(null)
      setError(null)
    }
  }

  if (name === null) {
    return (
      <button type="button" className="secondary-btn inspector-btn" disabled={!note.canTurnInto} onClick={() => void open()}>
        Turn into note
      </button>
    )
  }
  return (
    <div className="note-name">
      <div className="note-name-field">
        <input
          ref={input}
          className="text-input"
          aria-label="Note name"
          value={name}
          maxLength={80}
          spellCheck={false}
          disabled={busy}
          onChange={(e) => {
            setName(e.currentTarget.value)
            setError(null)
          }}
          onKeyDown={onKey}
          onBlur={() => !busy && error === null && setName(null)}
        />
        <span className="note-name-ext">.md</span>
      </div>
      {error && (
        <p className="note-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

/** N19, T9: the note's file name, renamed where it is typed. */
function NoteName({ editor, path, disabled }: { editor: Editor; path: string; disabled: boolean }) {
  const stem = noteStem(path)
  const [error, setError] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const commit = async (el: HTMLInputElement) => {
    const value = el.value
    if (value.trim() === '' || value.trim() === stem) {
      el.value = stem
      return
    }
    const why = await editor.renameNote(value.slice(value.lastIndexOf('/') + 1))
    setError(why)
    if (why && input.current) input.current.value = stem
  }
  const onKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation()
    if (e.key === 'Enter') e.currentTarget.blur()
    if (e.key === 'Escape') {
      e.currentTarget.value = stem
      setError(null)
      e.currentTarget.blur()
    }
  }
  return (
    <>
      <div className="inspector-row">
        <label htmlFor="note-file-name">File</label>
        <div className="note-name-field">
          <input
            id="note-file-name"
            key={path}
            ref={input}
            className="text-input"
            defaultValue={stem}
            maxLength={120}
            spellCheck={false}
            disabled={disabled}
            onBlur={(e) => void commit(e.currentTarget)}
            onKeyDown={onKey}
            {...{ [SETTLE_ON_LEAVE]: '' }}
          />
          <span className="note-name-ext">.md</span>
        </div>
      </div>
      {error && (
        <p className="note-error" role="alert">
          {error}
        </p>
      )}
    </>
  )
}

/** Rule 67: what changed outside, before and after, with Restore. */
function OutsideChange({ editor, outside, canChange }: { editor: Editor; outside: NonNullable<NoteSelectionInfo['outside']>; canChange: boolean }) {
  const [open, setOpen] = useState(false)
  const rows = open ? lineDiff(outside.before, outside.after) : []
  return (
    <div className="note-outside">
      <button type="button" className="note-pill" data-kind="outside" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        Changed outside · {timeOf(outside.at)}
      </button>
      {open && (
        <div className="note-diff" role="region" aria-label="Before and after">
          <ol className="note-diff-lines">
            {rows.map((r, i) => (
              <li key={i} className={`note-diff-${r.kind}`}>
                {r.kind === 'gap' ? '…' : r.text || ' '}
              </li>
            ))}
          </ol>
          <div className="note-diff-actions">
            <button type="button" className="secondary-btn" disabled={!canChange} onClick={() => editor.restoreOutsideChange()}>
              Restore
            </button>
            <button type="button" className="secondary-btn" onClick={() => editor.dismissOutsideChange()}>
              Dismiss
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

/** The selection panel's note controls for the one selected text (N16, N19, N20). */
export function NotePanel({ editor, note }: { editor: Editor; note: NoteSelectionInfo }) {
  if (note.path === null) return <TurnIntoNote key="turn" editor={editor} note={note} />
  return (
    <>
      <NoteName editor={editor} path={note.path} disabled={!note.canChange || note.missing || note.pending} />
      {note.missing && (
        <div className="note-missing">
          <span className="note-pill" data-kind="missing">
            Missing note
          </span>
          <button type="button" className="secondary-btn inspector-btn" data-note-picker-opener="" disabled={!note.canChange} onClick={() => editor.openNotePicker('relink')}>
            Choose file…
          </button>
        </div>
      )}
      {!note.missing && note.outside && <OutsideChange editor={editor} outside={note.outside} canChange={note.canChange} />}
    </>
  )
}
