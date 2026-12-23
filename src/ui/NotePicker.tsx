import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { Editor } from '../editor/Editor.ts'
import type { DeletedNoteRow, NoteRow } from '../persistence/vaultApi.ts'

/** When a note was deleted, as the Recently deleted list says it. */
function deletedWhen(at: number): string {
  const d = new Date(at)
  const today = new Date()
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return d.toDateString() === today.toDateString() ? time : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`
}

/**
 * N17, T5, T10 and rule 69: the notes under `notes/`, filtered by path and first line. Pressing one
 * puts a card of it in the middle of the view (`place`, Insert existing note…) or points the selected missing card
 * at it (`relink`, Choose file…). Under the list, Recently deleted brings binned notes back.
 *
 * N4: a board shows a note on one card at most. Insert existing note… lists a note the board shows with `On this
 * board` (pressing it selects that card); Choose file… does not offer a note another card shows.
 */
export function NotePicker({ editor, mode }: { editor: Editor; mode: 'place' | 'relink' }) {
  const [notes, setNotes] = useState<NoteRow[] | null>(null)
  const [deleted, setDeleted] = useState<DeletedNoteRow[]>([])
  const [filter, setFilter] = useState('')
  const [showDeleted, setShowDeleted] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const deletedId = useId()

  const load = useCallback(
    () =>
      editor.listNotes().then(
        (answer) => {
          setNotes(answer.notes)
          setDeleted(answer.deleted)
        },
        () => {
          setNotes([])
          setError('Yuriful can’t be reached.')
        },
      ),
    [editor],
  )

  useEffect(() => {
    field.current?.focus()
    let gone = false
    editor.listNotes().then(
      (answer) => {
        if (gone) return
        setNotes(answer.notes)
        setDeleted(answer.deleted)
      },
      () => {
        if (gone) return
        setNotes([])
        setError('Yuriful can’t be reached.')
      },
    )
    return () => {
      gone = true
    }
  }, [editor])

  // Escape, or a press anywhere else, closes it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      editor.closeNotePicker()
    }
    const onDown = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node) && !(e.target as Element).closest?.('[data-note-picker-opener]')) editor.closeNotePicker()
    }
    window.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onDown, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      document.removeEventListener('pointerdown', onDown, true)
    }
  }, [editor])

  const words = filter.trim().toLowerCase()
  const offered = mode === 'relink' ? (notes ?? []).filter((n) => !editor.noteOnBoard(n.path, true)) : (notes ?? [])
  const shown = offered.filter((n) => words === '' || n.path.toLowerCase().includes(words) || n.firstLine.toLowerCase().includes(words))

  const pick = async (path: string) => {
    if (busy) return
    setBusy(true)
    const why = mode === 'place' ? await editor.placeNote(path) : await editor.relinkNote(path)
    setBusy(false)
    if (why) setError(why)
    else editor.closeNotePicker()
  }

  const restore = async (binId: string) => {
    setBusy(true)
    const why = await editor.restoreBinnedNote(binId)
    setBusy(false)
    setError(why)
    await load()
  }

  return (
    <div
      ref={root}
      className="floating note-picker"
      role="dialog"
      aria-label={mode === 'place' ? 'Insert existing note' : 'Choose file'}
      data-clipboard="own"
      onKeyDown={(e) => e.stopPropagation()}
    >
      <input
        ref={field}
        className="board-search-field note-picker-field"
        type="search"
        placeholder="Filter notes"
        aria-label="Filter notes"
        value={filter}
        onChange={(e) => setFilter(e.currentTarget.value)}
      />
      {notes === null ? null : notes.length === 0 ? (
        <p className="note-picker-quiet">No notes yet. Select a text box and choose Create Markdown note.</p>
      ) : shown.length === 0 ? (
        <p className="note-picker-quiet">No note matches.</p>
      ) : (
        <ul className="note-picker-list" aria-label="Notes">
          {shown.map((n) => (
            <li key={n.path}>
              <button type="button" className="note-picker-row" disabled={busy} onClick={() => void pick(n.path)}>
                <span className="note-picker-path">{n.path}</span>
                {n.firstLine && <span className="note-picker-line">{n.firstLine}</span>}
                {mode === 'place' && editor.noteOnBoard(n.path) && <span className="note-picker-here">On this board</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="note-picker-error" role="alert">
          {error}
        </p>
      )}
      {deleted.length > 0 && (
        <div className="note-picker-deleted">
          <button type="button" className="note-picker-toggle" aria-expanded={showDeleted} aria-controls={deletedId} onClick={() => setShowDeleted((v) => !v)}>
            Recently deleted ({deleted.length})
          </button>
          {showDeleted && (
            <ul id={deletedId} className="note-picker-list" aria-label="Recently deleted">
              {deleted.map((d) => (
                <li key={d.id} className="note-picker-binned">
                  <span className="note-picker-row-text">
                    <span className="note-picker-path">{d.path}</span>
                    <span className="note-picker-line">{deletedWhen(d.deletedAt)}</span>
                  </span>
                  <button type="button" className="secondary-btn note-picker-restore" disabled={busy} aria-label={`Restore ${d.path}`} onClick={() => void restore(d.id)}>
                    Restore
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
