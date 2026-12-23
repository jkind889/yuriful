import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { Editor, EditorState } from '../editor/Editor.ts'
import { wikiRanges } from '../editor/wikiHit.ts'
import { addressOf, nameOf } from '../model/boardAddress.ts'
import type { WikiBoard, WikiIndex } from '../model/wikiIndex.ts'
import type { WikiTarget } from '../model/wikiLinks.ts'
import { foldCase } from '../model/vaultNames.ts'
import { VAULT_HEADER } from '../persistence/vaultApi.ts'

/**
 * Slice 14, X1, X4 and X5: following `[[...]]` links written on cards, showing them as links (dimmer
 * when the note or frame is not there), and the selection panel's "Linked from". Everything is read
 * from the vault's link index (`GET /api/links`), with this board's own entry replaced by the editor's
 * live one, so that changes not saved yet count. The index is asked again only when something may have
 * changed it (a save, a note made or placed, coming back to the window), and then only once it is needed.
 */

// ---- rules: where a link goes, and what links to a card ----------------------------------------

/** The board a link index entry is about, from the current one's point of view. */
export interface LinksBoard {
  id: string
  file: string
  vault?: string
}

/** One card or frame on a board. */
export interface Place {
  board: WikiBoard
  id: string
}

/** A note path or name as links and index entries compare it: under `notes/`, without `.md`, case folded. */
export const noteKey = (path: string): string => foldCase(path.replace(/\\/g, '/').replace(/\.md$/i, ''))

/** A note path's name, as a person reads it: its file name without `.md`. */
export const noteName = (path: string): string => {
  const file = path.replace(/\\/g, '/').split('/').pop() ?? path
  return file.replace(/\.md$/i, '')
}

/** The vault's boards, this one replaced by its live entry (unsaved changes included), this one first. */
export function boardsWith(index: WikiIndex | null, live: WikiBoard | null): WikiBoard[] {
  const others = (index?.boards ?? []).filter((b) => b.id !== live?.id)
  return live ? [live, ...others] : others
}

/** Every card of a note, on every board, in board order. */
export function placesOfNote(boards: readonly WikiBoard[], key: string): Place[] {
  return boards.flatMap((board) => board.cards.filter((c) => c.noteFile !== undefined && noteKey(c.noteFile) === key).map((c) => ({ board, id: c.id })))
}

/** Where following a link, or an entry of "Linked from", goes. */
export type Destination =
  /** A card or frame on this board: it is selected and shown. */
  | { kind: 'here'; id: string }
  /** On other boards only: one place per board, each opened by its address. */
  | { kind: 'away'; places: Place[] }
  /** A note on no board: Insert note here. */
  | { kind: 'unplaced'; path: string }
  /** A note that does not exist: following the link makes it (X4). */
  | { kind: 'new-note'; name: string }
  /** A frame, or its board, that is not there: nothing is made. */
  | { kind: 'no-frame'; board: string | null; name: string }

/** One place per board, in board order (a board that holds several cards of a note is listed once). */
const onePerBoard = (places: readonly Place[]): Place[] => places.filter((p, i) => places.findIndex((q) => q.board.id === p.board.id) === i)

/** Where a set of places goes: this board's first, else the other boards (X1). */
function toPlaces(places: readonly Place[], current: string): Destination | null {
  const here = places.find((p) => p.board.id === current)
  if (here) return { kind: 'here', id: here.id }
  return places.length > 0 ? { kind: 'away', places: onePerBoard(places) } : null
}

/** The board a frame link names: by title, or by file name; an empty name is this board. */
function boardNamed(boards: readonly WikiBoard[], name: string, current: string): WikiBoard | undefined {
  if (name.trim() === '') return boards.find((b) => b.id === current)
  const key = foldCase(name.trim())
  return boards.find((b) => foldCase(b.title) === key) ?? boards.find((b) => foldCase(nameOf(b.file)) === key)
}

/** Where a written link goes (X1, X4). `notes` are the vault's note files. */
export function destinationOf(target: WikiTarget, boards: readonly WikiBoard[], notes: WikiIndex['notes'], current: string): Destination {
  if (target.kind === 'frame') {
    const board = boardNamed(boards, target.board, current)
    const frame = board?.frames.find((f) => foldCase(f.name) === foldCase(target.name.trim()))
    if (!board || !frame) return { kind: 'no-frame', board: board ? null : target.board.trim(), name: target.name.trim() }
    return board.id === current ? { kind: 'here', id: frame.id } : { kind: 'away', places: [{ board, id: frame.id }] }
  }
  const key = noteKey(target.name)
  const placed = toPlaces(placesOfNote(boards, key), current)
  if (placed) return placed
  const file = notes.find((n) => noteKey(n.path) === key)
  return file ? { kind: 'unplaced', path: file.path } : { kind: 'new-note', name: target.name.trim().replace(/\.md$/i, '') }
}

/** Whether a written link has somewhere to go: its note exists, or its frame. */
export function linkResolves(target: WikiTarget, boards: readonly WikiBoard[], notes: WikiIndex['notes'], current: string): boolean {
  const to = destinationOf(target, boards, notes, current)
  return to.kind !== 'new-note' && to.kind !== 'no-frame'
}

/** One entry of "Linked from": a note (all its cards and its file together), or a card or frame that is not a note. */
export interface LinkSource {
  key: string
  label: string
  /** A note: its path under `notes/`. */
  note?: string
  places: Place[]
}

/**
 * "Linked from" for a card of this board (X5, X3): each note and card that links to it, each once. For a
 * note card that is every card and note file whose words link to the note, and every wire drawn to any
 * card of the note; for another card, the wires drawn to it. A note links to itself in no entry. This
 * board's entries come first, then by name.
 */
export function linkSources(selected: string, boards: readonly WikiBoard[], notes: WikiIndex['notes'], current: string): LinkSource[] {
  const board = boards.find((b) => b.id === current)
  const card = board?.cards.find((c) => c.id === selected)
  if (!board || !card) return []
  const noteOf = card.noteFile !== undefined ? noteKey(card.noteFile) : null
  // The cards the links and wires may reach: every card of the note, or this card.
  const reached = noteOf !== null ? placesOfNote(boards, noteOf) : [{ board, id: selected }]
  const isReached = (b: WikiBoard, id: string) => reached.some((p) => p.board.id === b.id && p.id === id)
  const self = noteOf !== null ? `note:${noteOf}` : `card:${current}/${selected}`
  const linksHere = (t: WikiTarget) => noteOf !== null && t.kind === 'note' && noteKey(t.name) === noteOf
  const out = new Map<string, LinkSource>()
  const addNote = (path: string) => {
    const key = `note:${noteKey(path)}`
    if (key === self || out.has(key)) return
    out.set(key, { key, label: noteName(path), note: path, places: placesOfNote(boards, noteKey(path)) })
  }
  const addItem = (b: WikiBoard, id: string) => {
    const c = b.cards.find((x) => x.id === id)
    if (c?.noteFile !== undefined) return addNote(c.noteFile)
    const frame = c ? undefined : b.frames.find((f) => f.id === id)
    if (!c && !frame) return
    const key = `card:${b.id}/${id}`
    if (key === self || out.has(key)) return
    out.set(key, { key, label: c ? c.label : frame!.name, places: [{ board: b, id }] })
  }
  // A local edit reaches the card before the note file and its indexed copies.
  // Prefer the live words for that note wherever it appears. Wires stay per board.
  const liveNotes = new Set(board.cards.flatMap(c => c.noteFile ? [noteKey(c.noteFile)] : []))
  for (const b of boards) {
    for (const c of b.cards) {
      if (b !== board && c.noteFile && liveNotes.has(noteKey(c.noteFile))) continue
      if (c.links.some(linksHere)) addItem(b, c.id)
    }
    for (const w of b.wires) if (isReached(b, w.to)) addItem(b, w.from)
  }
  for (const n of notes) if (!liveNotes.has(noteKey(n.path)) && n.links.some(linksHere)) addNote(n.path)
  const here = (s: LinkSource) => (s.places.some((p) => p.board.id === current) ? 0 : 1)
  return [...out.values()].sort((a, b) => here(a) - here(b) || a.label.localeCompare(b.label))
}

/** Where an entry of "Linked from" goes. */
export function sourceDestination(source: LinkSource, current: string): Destination | null {
  return toPlaces(source.places, current) ?? (source.note !== undefined ? { kind: 'unplaced', path: source.note } : null)
}

/** The address of a card or frame on another board: the board's page, at the item. */
export const placeAddress = (p: Place): string => `${addressOf(p.board.file)}#${encodeURIComponent(p.id)}`

// ---- the index ---------------------------------------------------------------------------------

/** How long a fresh index answers without asking again, even when nothing local has changed. */
const FRESH_MS = 30_000

function useLinkIndex(board: LinksBoard | null, state: EditorState | null) {
  const vault = board?.vault
  const key = board ? `vault:${vault ?? ''}` : null
  // The index is the vault's: it is kept with the vault it came from, and another vault's is never shown.
  const [held, setHeld] = useState<{ key: string; index: WikiIndex } | null>(null)
  const index = held !== null && held.key === key ? held.index : null
  const latest = useRef<WikiIndex | null>(null)
  useEffect(() => {
    latest.current = index
  }, [index])
  const stale = useRef(true)
  const asked = useRef(0)
  const pending = useRef<{ key: string; ask: Promise<WikiIndex | null> } | null>(null)

  const load = useCallback((): Promise<WikiIndex | null> => {
    if (key === null) return Promise.resolve(null)
    if (pending.current?.key === key) return pending.current.ask
    stale.current = false
    asked.current = Date.now()
    const ask = fetch('/api/links', { headers: { Accept: 'application/json', ...(vault !== undefined && { [VAULT_HEADER]: vault }) }, cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((body: (WikiIndex & { ok?: boolean }) | null) => {
        if (!body?.ok) return null
        const next: WikiIndex = { notes: body.notes ?? [], boards: body.boards ?? [] }
        setHeld({ key, index: next })
        return next
      })
      .catch(() => null)
      .finally(() => {
        if (pending.current?.ask === ask) pending.current = null
      })
    pending.current = { key, ask }
    return ask
  }, [key, vault])

  /** The index, asked again first when it may be out of date; the one there is otherwise. */
  const fresh = useCallback(async (): Promise<WikiIndex | null> => {
    if (stale.current || Date.now() - asked.current > FRESH_MS) return (await load()) ?? latest.current
    return pending.current ? ((await pending.current.ask) ?? latest.current) : latest.current
  }, [load])

  // Asked once when the board opens, and again for another vault.
  useEffect(() => {
    stale.current = true
    void load()
  }, [load])

  // A save may have changed a note's words or another board's links (a note shown here too): marked, not asked.
  const save = state?.save
  useEffect(() => {
    if (save?.kind === 'saved') stale.current = true
  }, [save])
  // Back from Obsidian or another tab: whatever changed there is asked for once the window has the focus.
  useEffect(() => {
    if (key === null) return
    const back = () => {
      stale.current = true
      void load()
    }
    window.addEventListener('focus', back)
    return () => window.removeEventListener('focus', back)
  }, [key, load])

  const markStale = useCallback(() => {
    stale.current = true
  }, [])
  return { index, fresh, load, markStale }
}

// ---- links drawn on cards ------------------------------------------------------------------------

type HighlightLike = { add(range: Range): void }
type Highlights = { set(name: string, h: HighlightLike): void; delete(name: string): void }

/**
 * Written links look like links: an underline in the accent colour, dimmer for a note or frame that is
 * not there (X4). Drawn with the browser's highlights over each card's static words, so nothing on the
 * card, its layout or the canvas changes; a card being edited is left to its editor.
 */
function useLinkHighlights(editor: Editor, board: LinksBoard | null, index: WikiIndex | null, ready: boolean) {
  const indexRef = useRef(index)
  useEffect(() => {
    indexRef.current = index
  }, [index])
  const paintRef = useRef<() => void>(() => {})
  useEffect(() => {
    const registry = (globalThis.CSS as unknown as { highlights?: Highlights } | undefined)?.highlights
    const Make = (globalThis as unknown as { Highlight?: new () => HighlightLike }).Highlight
    const scene = document.querySelector('.scene-objects')
    if (!board || !ready || !registry || !Make || !scene) return
    let frame = 0
    const paint = () => {
      frame = 0
      const found = Array.from(scene.querySelectorAll('.scene-text')).flatMap((card) => wikiRanges(card))
      const linked = new Make()
      const missing = new Make()
      if (found.length > 0) {
        const current = indexRef.current
        const boards = boardsWith(current, editor.wikiBoard(board.id, board.file))
        // Until the index has come, nothing is drawn as missing.
        for (const { range, target } of found) (current === null || linkResolves(target, boards, current.notes, board.id) ? linked : missing).add(range)
      }
      registry.set('yp-wiki', linked)
      registry.set('yp-wiki-missing', missing)
    }
    const later = () => {
      if (!frame) frame = requestAnimationFrame(paint)
    }
    paintRef.current = later
    // Typing in the card being edited changes nothing drawn here: its words are the editor's until it closes.
    const editing = (n: Node) => (n instanceof Element ? n : n.parentElement)?.closest('.scene-text.is-editing') != null
    const watch = new MutationObserver((records) => {
      if (records.some((r) => r.type === 'attributes' || !editing(r.target))) later()
    })
    watch.observe(scene, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class'] })
    paint()
    return () => {
      watch.disconnect()
      cancelAnimationFrame(frame)
      paintRef.current = () => {}
      registry.delete('yp-wiki')
      registry.delete('yp-wiki-missing')
    }
  }, [editor, board, ready])
  // A new index can change which links are missing.
  useEffect(() => paintRef.current(), [index])
}

// ---- the choice beside a followed link -----------------------------------------------------------

type Choice =
  | { kind: 'boards'; source: string; title: string; places: Place[] }
  | { kind: 'unplaced'; source: string; title: string; path: string }
  | { kind: 'message'; source: string; message: string }

/** A short list beside the card a link was followed from: the boards it is on, Insert note here, or why nothing happened. */
function ChoicePopover({ choice, onPlace, onClose }: { choice: Choice; onPlace: (path: string) => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState<{ left: number; top: number } | null>(null)
  const id = useId()

  useLayoutEffect(() => {
    const el = box.current
    const root = el?.parentElement
    if (!el || !root) return
    const area = root.getBoundingClientRect()
    const card = document.querySelector(`.scene-item[data-id="${CSS.escape(choice.source)}"]`)?.getBoundingClientRect()
    const w = el.offsetWidth
    const h = el.offsetHeight
    const fit = (v: number, size: number, room: number) => Math.max(8, Math.min(v, room - size - 8))
    if (!card) return setAt({ left: fit((area.width - w) / 2, w, area.width), top: fit(area.height / 3, h, area.height) })
    const below = card.bottom - area.top + 10
    const top = below + h + 8 <= area.height ? below : card.top - area.top - h - 10
    setAt({ left: fit(card.left - area.left, w, area.width), top: fit(top, h, area.height) })
  }, [choice])

  // Esc or a press anywhere else closes it; the press then does what it does.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    const outside = (e: PointerEvent) => {
      if (!(e.target instanceof Node && box.current?.contains(e.target))) onClose()
    }
    window.addEventListener('keydown', key)
    document.addEventListener('pointerdown', outside, true)
    return () => {
      window.removeEventListener('keydown', key)
      document.removeEventListener('pointerdown', outside, true)
    }
  }, [onClose])

  return (
    <div
      ref={box}
      className="floating wiki-choice"
      role="dialog"
      aria-labelledby={choice.kind === 'message' ? undefined : `${id}-title`}
      aria-label={choice.kind === 'message' ? choice.message : undefined}
      style={at ? { left: at.left, top: at.top } : { visibility: 'hidden', left: 0, top: 0 }}
      data-testid="wiki-choice"
    >
      {choice.kind === 'message' ? (
        <p className="wiki-choice-message">{choice.message}</p>
      ) : (
        <>
          <div className="wiki-choice-title" id={`${id}-title`}>
            {choice.title}
          </div>
          {choice.kind === 'boards' ? (
            <ul className="wiki-choice-list">
              {choice.places.map((p) => (
                <li key={p.board.id}>
                  <a className="wiki-choice-board" href={placeAddress(p)}>
                    {p.board.title || nameOf(p.board.file)}
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <button type="button" className="secondary-btn inspector-btn" onClick={() => onPlace(choice.path)}>
              Insert note here
            </button>
          )}
        </>
      )}
    </div>
  )
}

// ---- Linked from ---------------------------------------------------------------------------------

function LinkedFrom({ sources, current, onGo, onPlace }: { sources: readonly LinkSource[]; current: string; onGo: (id: string) => void; onPlace: (path: string) => void }) {
  const id = useId()
  const [open, setOpen] = useState<string | null>(null)
  return (
    <div className="linked-from" data-testid="linked-from">
      <div className="inspector-row">
        <span id={`${id}-label`}>Linked from</span>
      </div>
      <ul className="linked-list" aria-labelledby={`${id}-label`}>
        {sources.map((s) => {
          const to = sourceDestination(s, current)
          const where = to?.kind === 'away' ? (to.places.length === 1 ? to.places[0]!.board.title || nameOf(to.places[0]!.board.file) : `${to.places.length} boards`) : null
          return (
            <li key={s.key}>
              {to?.kind === 'unplaced' ? (
                <div className="linked-entry linked-unplaced">
                  <span className="linked-name">{s.label}</span>
                  <button type="button" className="text-btn linked-add" onClick={() => onPlace(to.path)}>
                    Insert note here
                  </button>
                </div>
              ) : to?.kind === 'away' && to.places.length === 1 ? (
                <a className="linked-entry" href={placeAddress(to.places[0]!)}>
                  <span className="linked-name">{s.label}</span>
                  <span className="linked-where">{where}</span>
                </a>
              ) : (
                <button
                  type="button"
                  className="linked-entry"
                  aria-expanded={to?.kind === 'away' ? open === s.key : undefined}
                  onClick={() => {
                    if (to?.kind === 'here') onGo(to.id)
                    else if (to?.kind === 'away') setOpen((k) => (k === s.key ? null : s.key))
                  }}
                >
                  <span className="linked-name">{s.label}</span>
                  {where && <span className="linked-where">{where}</span>}
                </button>
              )}
              {to?.kind === 'away' && to.places.length > 1 && open === s.key && (
                <ul className="linked-boards">
                  {to.places.map((p) => (
                    <li key={p.board.id}>
                      <a href={placeAddress(p)}>{p.board.title || nameOf(p.board.file)}</a>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

// ---- the hook Overlays mounts --------------------------------------------------------------------

/** The one selected card or frame of the board (not a wire, not several), or null. */
const selectedOne = (state: EditorState | null): string | null => {
  const s = state?.selection
  if (!s || s.count !== 1 || s.kind === 'wire' || s.kind === 'multiple') return null
  return state.layers.find((l) => l.selected)?.id ?? null
}

/**
 * Links across the vault on a saved folder board (`board`; null elsewhere, where it does nothing):
 * `linkedFrom` goes in the selection panel, `overlay` over the canvas.
 */
export function useVaultLinks(editor: Editor, state: EditorState | null, board: LinksBoard | null): { linkedFrom: ReactNode; overlay: ReactNode } {
  // Only a change of board, file or vault starts again (the caller makes a new object each render).
  const boardId = board?.id
  const boardFile = board?.file
  const vault = board?.vault
  const here = useMemo<LinksBoard | null>(
    () => (boardId !== undefined && boardFile !== undefined ? { id: boardId, file: boardFile, ...(vault !== undefined && { vault }) } : null),
    [boardId, boardFile, vault],
  )
  const { index, fresh, load, markStale } = useLinkIndex(here, state)
  // A choice belongs to the board it was opened on.
  const [held, setHeld] = useState<{ on: LinksBoard; choice: Choice } | null>(null)
  const choice = held !== null && held.on === here ? held.choice : null
  const setChoice = useCallback((next: Choice | null) => setHeld(next && here ? { on: here, choice: next } : null), [here])
  useLinkHighlights(editor, here, index, !!state?.ready)

  const place = useCallback(
    async (path: string, source: string) => {
      setHeld(null)
      markStale()
      const message = await editor.placeNote(path)
      if (message) setChoice({ kind: 'message', source, message })
      void load()
    },
    [editor, load, markStale, setChoice],
  )

  // X1, X4: Ctrl/Cmd+click on a written link (the editor decides the click, then asks here).
  const freshRef = useRef(fresh)
  useEffect(() => {
    freshRef.current = fresh
  }, [fresh])
  useEffect(() => {
    if (!here) return
    let gone = false
    editor.setWikiFollower((source, target) => {
      void (async () => {
        const current = await freshRef.current()
        if (gone) return
        const boards = boardsWith(current, editor.wikiBoard(here.id, here.file))
        const to = destinationOf(target, boards, current?.notes ?? [], here.id)
        setChoice(null)
        if (to.kind === 'here') void editor.openAt(to.id)
        else if (!current) setChoice({ kind: 'message', source, message: 'Could not check links. Try again when Yuriful is connected.' })
        else if (to.kind === 'away' && to.places.length === 1) window.location.assign(placeAddress(to.places[0]!))
        else if (to.kind === 'away') setChoice({ kind: 'boards', source, title: target.name, places: to.places })
        else if (to.kind === 'unplaced') setChoice({ kind: 'unplaced', source, title: noteName(to.path), path: to.path })
        else if (to.kind === 'new-note') {
          markStale()
          const message = await editor.createLinkedNote(to.name, source)
          if (gone) return
          if (message) setChoice({ kind: 'message', source, message })
          void load()
        } else {
          const message = to.board !== null ? `No board called “${to.board}”` : `No frame called “${to.name}”`
          setChoice({ kind: 'message', source, message })
        }
      })()
    })
    return () => {
      gone = true
      editor.setWikiFollower(null)
    }
  }, [editor, here, load, markStale, setChoice])

  // X5: Linked from, for the one selected card. The index is asked again, if it may be out of date, once the selection settles on a card.
  const selected = selectedOne(state)
  const gesturing = !!state?.gesturing
  useEffect(() => {
    if (selected !== null && !gesturing) void fresh()
  }, [selected, gesturing, fresh])
  const save = state?.save
  const sources = useMemo(() => {
    if (!here || selected === null) return []
    void save // the live board changes with each edit, which also changes the save state
    const boards = boardsWith(index, editor.wikiBoard(here.id, here.file))
    return linkSources(selected, boards, index?.notes ?? [], here.id)
  }, [editor, here, selected, index, save])

  const closeChoice = useCallback(() => setHeld(null), [])
  return {
    linkedFrom:
      here && selected && sources.length > 0 ? (
        <LinkedFrom key={selected} sources={sources} current={here.id} onGo={(id) => void editor.openAt(id)} onPlace={(path) => void place(path, selected)} />
      ) : null,
    overlay: choice ? <ChoicePopover choice={choice} onPlace={(path) => void place(path, choice.source)} onClose={closeChoice} /> : null,
  }
}
