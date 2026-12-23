/**
 * Note cards and their files (agent canvas Slice 5, Step 5d: N16 to N20, spec rules 62 to 69, T3,
 * T6, T7, T9). Knows nothing of Fabric: the editor hands it the note cards on the canvas and does
 * what it asks to them (`NoteSyncHost`).
 *
 * The rules it keeps:
 *
 * - S1. Every note a card on the board names is read from its file once (`GET /api/notes/<path>`).
 *   The card then shows the file's words; that changes neither the board's history nor its save
 *   status (a refresh, not an edit). A file that is not there leaves the card "missing" (rule 69): its
 *   last known words, read-only. Until that first read has answered with the file, the card shows the
 *   words the board stored and cannot be changed, as a waiting copy cannot (N5): nothing typed is then
 *   replaced by the read. A read that fails is asked again every two seconds while the board names the
 *   note. All of them are read again when the live link comes back after a break (`reread`), which holds
 *   back no save. A note whose words the tab already has (`adopt`: Insert existing note…, Choose file…,
 *   Create Markdown note, a copy's file) needs no read.
 * - S2. A card whose words differ from its file's (typed into, formatted, an undo or redo) writes them
 *   to the file, changing only the lines touched (`writeNoteMarkdown` over the file as last read, rule
 *   66), against the revision last read. A card that shows exactly what its file shows is not changed, whatever
 *   the file holds that a card can't show (`markdownOfBlocks`). Saves of one note go one at a time, half a second after the
 *   last change, and at once when the edit ends or the page is hidden. A board shows a note on one card
 *   at most (N4): what is saved for a note is its one card's words, and the answer to a save changes no card.
 * - S3. A save refused as stale (409) is merged line by line with what the file holds now
 *   (`mergeNoteLines`, T3) and saved again over it: nothing outside is overwritten. The merge takes the
 *   card's words as they are when the refusal comes back, typing done while the save was out included.
 * - S4. A note changed outside while its card is not edited and nothing of it is waiting to be saved:
 *   its card shows the new words at once, and the note is marked "changed outside" with the
 *   time and the words before (rule 67), until restored or dismissed. Every step of the board's
 *   history takes the new words, so Undo never brings the old ones back to the file, and the board
 *   stores them as its card's last known words (rule 69) without a step of its own. Restore writes the
 *   words before back byte for byte (line endings included).
 * - S5. A note changed outside while its card is edited, or with a change waiting: merged line by
 *   line (T3); the edited text takes the merge as a change outside its own undo history (its caret
 *   stays on its word), clashing lines are marked by their words as the card shows them, and the merge
 *   is saved. While a card is edited, the merge's base is the file as it was when the edit began (or as
 *   the last merge left it), not as this tab's own saves left it: a line typed and already saved still
 *   counts as typed, so an outside save over it clashes instead of replacing it.
 * - S6. A note deleted outside, or renamed outside: its card is missing (rule 69), and the board
 *   stores its words as they are. A note renamed in a tab (`updatedBoards` given): its card names the
 *   new path (T9).
 * - S7. A note whose last card goes from the board by a delete (or cut) goes to
 *   the bin unless a card on another board still names it (T7), with "<name> moved to the bin" and
 *   Undo. One whose card goes by Undo or Redo goes to the bin quietly, and only when this tab made the
 *   file or binned it before (a note placed with Insert existing note… and then undone stays in `notes/`). A file
 *   that cannot go to the bin (held by another program, say) stays, and a delete says so.
 * - S8. A card that comes back (Undo, Redo) naming a note this tab binned brings the file back from
 *   the bin (T7, T10).
 * - S9. A copy of a note card (Duplicate, paste) gets a file of its own, `<name> 2.md` (T6), holding the
 *   note's words; until it has, it cannot be edited and is not counted.
 */
import { canonicalTextContent, contentOfBlocks, legacyToBlocks, plainTextOf, withBlocks } from '../model/textDoc.ts'
import { DEFAULT_FONT } from '../model/richText.ts'
import type { BlockNode, FontId, TextRecord } from '../model/types.ts'
import { blocksToNoteDoc, mergeNoteLines, noteDocToBlocks, readNoteMarkdown, sanitizeNoteName, writeNoteMarkdown } from '../model/notes/index.ts'
import type { NoteBlock, NoteDocument } from '../model/notes/index.ts'
import { rewriteWikiMarkdown, type WikiRename } from '../model/wikiLinks.ts'
import { textRevision } from '../persistence/sha256.ts'
import { lcsStringMatches } from '../model/notes/noteMerge.ts'
import type { NoteApi } from '../persistence/noteApi.ts'
import type { LiveNoteMessage, NoteRefusal } from '../persistence/vaultApi.ts'

// ---- pure helpers -------------------------------------------------------------------------------

/** The fields of a text record that make up its words. */
export type NoteTextSource = Pick<TextRecord, 'text' | 'font' | 'align' | 'color' | 'spans' | 'headings' | 'blocks'>

/** A text record's words as blocks, as loading reads them. */
export function blocksOfText(rec: NoteTextSource): BlockNode[] {
  const c = canonicalTextContent(rec as unknown as Record<string, unknown>)
  if (!c) return [{ type: 'paragraph' }]
  return c.blocks ?? legacyToBlocks(c.text, { spans: c.spans, headings: c.headings }, c.font ?? DEFAULT_FONT)
}

// `contentOfBlocks` and `withBlocks` live in `src/model/textDoc.ts`, so that the proposal model builds a
// note card's words exactly as the editor does (agent canvas Slice 7). Re-exported here for the editor.
export { contentOfBlocks, withBlocks }

/** A note's file as a card in `font` can show it. */
interface NoteOnCard {
  font: FontId
  /** The words the card shows for it, as `blocksOfText` gives them. */
  shown: string
  /** The file without the fonts the card has anyway: the card's words don't name those. */
  base: NoteDocument
}

/** Asked for every note card at every edit, so each file read is worked out once per font. */
const onCards = new WeakMap<NoteDocument, NoteOnCard>()

function noteOnCard(doc: NoteDocument, font: FontId = DEFAULT_FONT): NoteOnCard {
  const known = onCards.get(doc)
  if (known?.font === font) return known
  const withoutFont = (key: string, value: unknown) => (key === 'font' && value === font ? undefined : value)
  const made: NoteOnCard = {
    font,
    shown: JSON.stringify(blocksOfText(contentOfBlocks(noteDocToBlocks(doc, font), { font }))),
    base: { ...doc, originalBlocks: JSON.parse(JSON.stringify(doc.originalBlocks ?? doc.blocks, withoutFont)) as NoteBlock[] },
  }
  onCards.set(doc, made)
  return made
}

/**
 * The Markdown a card's words write over the file as last read (`base`), or fresh when there is none. A card
 * that shows exactly what the file shows on it gives the file's own bytes: some files hold what no card can
 * show (blank lines only, a font that is also the card's), and that is not a change.
 */
export function markdownOfBlocks(blocks: readonly BlockNode[], font: FontId | undefined, base?: NoteDocument | null): string {
  if (!base) return writeNoteMarkdown(blocksToNoteDoc(blocks, font))
  const file = noteOnCard(base, font)
  if (base.source !== undefined && JSON.stringify(blocks) === file.shown) return base.source
  return writeNoteMarkdown(blocksToNoteDoc(blocks, font), file.base)
}

/** A note's file name without `.md`, as the panel and the bin line show it. */
export const noteStem = (path: string): string => path.replace(/\.md$/i, '')
/** A note's file name, without its folders. */
export const noteBaseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

/** One line of a before/after view of a note (`lineDiff`). */
export interface DiffRow {
  kind: 'same' | 'removed' | 'added' | 'gap'
  text: string
}

/** The lines that differ between `before` and `after`, with `context` unchanged lines round each change and a gap row for the rest. */
export function lineDiff(before: string, after: string, context = 1): DiffRow[] {
  const split = (s: string) => (s === '' ? [] : s.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n'))
  const a = split(before)
  const b = split(after)
  const rows: DiffRow[] = []
  let i = 0
  let j = 0
  for (const [ai, bj] of [...lcsStringMatches(a, b), [a.length, b.length] as [number, number]]) {
    while (i < ai) rows.push({ kind: 'removed', text: a[i++]! })
    while (j < bj) rows.push({ kind: 'added', text: b[j++]! })
    if (ai < a.length) rows.push({ kind: 'same', text: a[ai]! })
    i = ai + 1
    j = bj + 1
  }
  const keep = rows.map((r, k) => r.kind !== 'same' || rows.slice(Math.max(0, k - context), k + context + 1).some((n) => n.kind !== 'same'))
  const out: DiffRow[] = []
  rows.forEach((r, k) => {
    if (keep[k]) out.push(r)
    else if (out[out.length - 1]?.kind !== 'gap') out.push({ kind: 'gap', text: '' })
  })
  return out
}

const NAME_REFUSED = /[<>:"/\\|?*]/g

/**
 * N16, N19: what is wrong with a file name typed for a note (without `.md`), or null when it can be
 * used. A character no file name may hold, or a name with nothing usable in it (dots only, a name
 * Windows keeps for itself), is refused rather than quietly replaced.
 */
export function noteNameRefusal(stem: string): string | null {
  const bad = [...new Set(stem.match(NAME_REFUSED) ?? [])]
  if (bad.length > 0) return `A file name can’t contain ${bad.map((c) => `“${c}”`).join(' or ')}.`
  if (sanitizeNoteName(stem) === 'Note' && stem.trim().toLowerCase() !== 'note') return 'This name can’t be used for a file.'
  return null
}

/** The sentence a refused note request shows; `what` is what was being done. */
export function noteRefusalSentence(answer: NoteRefusal, name: string): string {
  switch (answer.error) {
    case 'exists':
      return `${name}.md already exists.`
    case 'busy':
      // The server names the file that is held (for a rename, the note as it is named now).
      return answer.message ?? `${answer.path !== undefined ? noteBaseName(answer.path) : `${name}.md`} is open in another program.`
    case 'not-found':
      return `${name}.md is no longer in notes.`
    case 'bad-path':
      return 'This name can’t be used for a file.'
    case 'cannot-write':
      return `Yuriful can’t write to ${answer.place}.`
    case 'conflict':
      return `${name}.md was changed meanwhile.`
  }
}

// ---- the sync -----------------------------------------------------------------------------------

/** A note card on the canvas, as the host reads it now. */
export interface NoteCard {
  id: string
  noteFile: string
  font?: FontId
  /** The card's words now (the edited text's, while it is edited). */
  blocks: BlockNode[]
  editing: boolean
}

export interface NoteSyncHost {
  readonly api: NoteApi
  /** The board file the tab has open (to leave out of the T7 check), or null. */
  boardFile(): string | null
  /** The board can be changed and written. */
  editable(): boolean
  /** Every note card on the canvas, a blank one being typed into included. */
  cards(): NoteCard[]
  /** Shows `blocks` on the card `id` (not edited), touching neither history nor the save status. */
  showBlocks(id: string, blocks: BlockNode[]): void
  /** The edited card takes `blocks` as a change outside its own undo history; `marked`: the lines changed outside to mark. */
  mergeIntoEdit(id: string, blocks: BlockNode[], marked: readonly string[]): void
  /**
   * Every history step's cards for which `pick` is true take `fn`'s record, and so do those of the scene an
   * open gesture or crop began from.
   */
  mapHistory(pick: (rec: TextRecord) => boolean, fn: (rec: TextRecord) => TextRecord): void
  /** The board stores its cards as they are now (their last known words, rule 69), with no history step. */
  persist(): void
  /** The cards `ids` (or every card naming `from`) name `to`, in every history step too; marks the board changed when `save`. */
  repoint(from: string, to: string, ids?: readonly string[]): void
  /** Ends the edit of the card `id`, if it is edited. */
  endEdit(id: string): void
  /** A line under the board; `undo` adds Undo to it. */
  notify(kind: 'info' | 'error', message: string, undo?: boolean): void
  /** What the panel and the badges show may have changed. */
  changed(): void
  now(): number
}

/** What the tab knows of one note. */
interface NoteState {
  path: string
  /** The file's Markdown as last read or written by this tab; null until read. */
  content: string | null
  doc: NoteDocument | null
  revision: string | null
  missing: boolean
  /** Rule 67: the words before an outside change, and when it came, until restored or dismissed. */
  outside: { before: string; after: string; at: number } | null
  /** T3: the lines a live merge marked, by their words as a card shows them, while its card is edited. */
  marked: string[]
  /**
   * S5: while its card is edited, the file as it was when the edit began, or as the last live merge
   * left it: what the edit's typing is told apart from. This tab's own saves do not move it. Null when
   * no card of it is edited.
   */
  editBase: string | null
  /** Rule 67: Restore's words before, written back byte for byte while a card shows exactly them. */
  restore: { content: string; doc: NoteDocument } | null
  /**
   * Goes up with everything that makes an answer still on its way out of date: the tab learns what the file
   * holds or that it is gone, the live link tells of the note, or the note is asked for again (`reread`). The
   * revision can't tell that: it is made from the words, so words written and taken back have the one they began with.
   */
  news: number
}

const freshState = (path: string): NoteState => ({ path, content: null, doc: null, revision: null, missing: false, outside: null, marked: [], editBase: null, restore: null, news: 0 })

/** The words a card shows for one line of a note's Markdown (its markers and inline formatting taken off). */
export function shownLine(line: string): string {
  const words = plainTextOf(noteDocToBlocks(readNoteMarkdown(line))).trim()
  return words !== '' ? words : line.trim()
}

/** Why the cards changed: an ordinary edit, a delete (or cut), or Undo or Redo. */
export type NoteChangeReason = 'edit' | 'delete' | 'history'

/** What the panel shows of the note a single selected card names. */
export interface NoteInfo {
  path: string
  missing: boolean
  /** The card is a copy whose file is being made: it cannot be edited yet. */
  pending: boolean
  /** N5: the note's file has not been read yet: the card cannot be edited yet, but it is the note's card. */
  reading: boolean
  outside: { before: string; after: string; at: number } | null
}

export const NOTE_SAVE_DELAY_MS = 500
const RETRY_MS = 2000
/** After this many failures in a row, about ten seconds, a note's words are still tried again but nobody waits for them. */
export const NOTE_TRIES = 5

export class NoteSync {
  private readonly notes = new Map<string, NoteState>()
  /** The notes the board named at the last look (`reconcile`). */
  private named = new Set<string>()
  /** T7: notes this tab put in the bin, by path, with their bin entry. */
  private readonly binned = new Map<string, string>()
  /** S7: notes this tab made or binned; only these go to the bin by Undo or Redo. */
  private readonly owned = new Set<string>()
  /** S9: copies waiting for a file of their own, by card id. */
  private readonly pending = new Set<string>()
  /** The copies among them whose file could not be made. */
  private readonly unmade = new Set<string>()
  /** Notes with words on their way to the file, from the change until the file holds them. */
  private readonly unsaved = new Set<string>()
  /** One request at a time per note: first reads, saves, bins and restores, in order. Reading again (`reread`) only uses its answer here. */
  private readonly chains = new Map<string, Promise<void>>()
  private readonly saveTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** How many times in a row a note's save has failed. */
  private readonly failures = new Map<string, number>()
  private lookTimer: ReturnType<typeof setTimeout> | null = null
  private lookReason: NoteChangeReason = 'edit'
  private disposed = false

  constructor(private readonly host: NoteSyncHost) {}

  // ---- what the UI reads

  info(card: { id: string; noteFile: string }): NoteInfo {
    const s = this.notes.get(card.noteFile)
    return { path: card.noteFile, missing: s?.missing === true, pending: this.pending.has(card.id), reading: this.unread(card.noteFile), outside: s?.outside ?? null }
  }

  /**
   * The card cannot be typed into: its note is missing (rule 69), its copy's file is not made yet (S9), or
   * its note's file has not been read yet (N5).
   */
  readOnly(card: { id: string; noteFile: string }): boolean {
    return this.pending.has(card.id) || this.notes.get(card.noteFile)?.missing === true || this.unread(card.noteFile)
  }

  /** N5: the tab has not had the note's words from its file yet (not read, not adopted) and does not know it missing. */
  private unread(path: string): boolean {
    const s = this.notes.get(path)
    return !s || (s.content === null && !s.missing)
  }

  /** The note's notes as badges: missing, or changed outside. */
  badge(path: string): 'missing' | 'outside' | null {
    const s = this.notes.get(path)
    return s?.missing ? 'missing' : s?.outside ? 'outside' : null
  }

  /** T3: the lines of the edited card marked as changed outside. */
  marked(path: string): readonly string[] {
    return this.notes.get(path)?.marked ?? []
  }

  /** The note's Markdown as last read, or null. */
  content(path: string): string | null {
    return this.notes.get(path)?.content ?? null
  }

  // ---- lifecycle

  /** The board opened (or was shown again): every note it names is read (S1). */
  opened() {
    this.named = new Set()
    this.reconcileNow('edit')
  }

  /** The board can finish saving before a note file does. Keep those words on the canvas. */
  hasLocalChanges() {
    return this.making() || (this.named.size > 0 && this.host.cards().some((card) => !this.stuck(card.noteFile) && this.ahead(card)))
  }

  /** Words are on their way to a note's file, or a copy's file is being made. Asked at every move of the view, so it reads no card. */
  get saving(): boolean {
    return this.making() || [...this.unsaved].some((path) => !this.stuck(path))
  }

  /**
   * Closing the tab now could lose words: a card has some that its file doesn't hold, a write is not settled, or a
   * copy's file is being made. Unlike `saving`, it never gives up on a file that can't be written.
   */
  get unwritten(): boolean {
    return this.making() || [...this.unsaved].some((path) => !this.notes.get(path)?.missing) || this.host.cards().some((card) => this.ahead(card))
  }

  private making(): boolean {
    return [...this.pending].some((id) => !this.unmade.has(id))
  }

  /** The note's file can't be written for now, so nothing should wait for it. */
  private stuck(path: string): boolean {
    return (this.failures.get(path) ?? 0) >= NOTE_TRIES
  }

  /** Replace the incoming board's cached words only. Earlier local note edits must remain undoable. */
  currentWords(card: TextRecord): TextRecord {
    const note = card.noteFile && this.notes.get(card.noteFile)
    if (!note || !note.doc || note.missing || this.pending.has(card.id)) return card
    // Words the file can't take yet stay on the card.
    const own = this.stuck(note.path) && this.localChange(note.path) !== null ? this.cardOf(note.path) : undefined
    return withBlocks(card, own?.blocks ?? noteDocToBlocks(note.doc, card.font))
  }

  dispose() {
    this.disposed = true
    if (this.lookTimer) clearTimeout(this.lookTimer)
    for (const t of this.saveTimers.values()) clearTimeout(t)
    this.saveTimers.clear()
  }

  /** The cards changed: looked at shortly, the strongest reason winning (a delete over an edit). */
  cardsChanged(reason: NoteChangeReason = 'edit') {
    if (this.disposed) return
    if (reason === 'delete' || (reason === 'history' && this.lookReason === 'edit')) this.lookReason = reason
    if (reason !== 'edit') return this.reconcileNow(this.lookReason)
    this.lookTimer ??= setTimeout(() => this.reconcileNow(this.lookReason), 0)
  }

  /** Saves every waiting change now (an edit ended, the page is hidden). */
  flush(path?: string): Promise<void> {
    this.reconcileNow(this.lookReason)
    const paths = path ? [path] : [...this.saveTimers.keys()]
    for (const p of paths) {
      const t = this.saveTimers.get(p)
      if (t) clearTimeout(t)
      this.saveTimers.delete(p)
      this.queueSave(p)
    }
    return Promise.all(paths.map((p) => this.chains.get(p) ?? Promise.resolve())).then(() => undefined)
  }

  /** The tab knows `path` holds `content` at `revision` (it just made or read it). */
  adopt(path: string, content: string, revision: string, opts: { owned?: boolean } = {}) {
    this.notes.set(path, { ...freshState(path), content, doc: readNoteMarkdown(content), revision })
    if (opts.owned) this.owned.add(path)
  }

  /** The cards whose files are being made (S9). */
  addPending(ids: readonly string[]) {
    for (const id of ids) {
      this.pending.add(id)
      this.unmade.delete(id)
    }
  }

  /**
   * S9, N4: each copy `ids` gets a file of its own holding its words (a copy made by Duplicate or paste, or
   * a card of a note another card of the board shows when the board opens, N4.6). The file is made before
   * the card names it. A copy whose file could not be made stays waiting, read-only and not counted, so the
   * board never shows its note on two cards; the board opened again gives it its file then.
   */
  async fork(ids: readonly string[]): Promise<void> {
    const cards = this.host.cards().filter((c) => ids.includes(c.id))
    this.addPending(cards.map((c) => c.id))
    this.host.changed()
    await Promise.all(
      cards.map(async (card) => {
        const s = this.notes.get(card.noteFile)
        // The copy holds the card's words, typing not yet saved included, written over the file as read.
        const content = markdownOfBlocks(card.blocks, card.font, s?.doc)
        try {
          const answer = await this.host.api.create(noteStem(card.noteFile), content, true)
          if (this.disposed) return
          if (!answer.ok) {
            this.unmade.add(card.id)
            this.host.notify('error', `Couldn’t copy ${noteStem(noteBaseName(card.noteFile))}.md: ${noteRefusalSentence(answer, noteStem(noteBaseName(card.noteFile)))}`)
            return
          }
          this.adopt(answer.path, content, answer.revision, { owned: true })
          this.named.add(answer.path)
          this.pending.delete(card.id)
          this.host.repoint(card.noteFile, answer.path, [card.id])
        } catch {
          this.unmade.add(card.id)
          if (!this.disposed) this.host.notify('error', `Couldn’t copy ${noteStem(noteBaseName(card.noteFile))}.md: Yuriful can’t be reached.`)
        }
      }),
    )
    if (this.disposed) return
    this.host.changed()
    this.reconcileNow('edit')
  }

  // ---- the board's cards against the files

  private reconcileNow(reason: NoteChangeReason) {
    if (this.lookTimer) clearTimeout(this.lookTimer)
    this.lookTimer = null
    this.lookReason = 'edit'
    if (this.disposed) return
    const before = this.named
    this.named = new Set(this.host.cards().flatMap((card) => (this.pending.has(card.id) ? [] : [card.noteFile])))
    for (const path of before) if (!this.named.has(path)) this.gone(path, reason)
    for (const path of this.named) {
      if (!before.has(path)) this.appeared(path)
      else if (this.differs(path)) this.scheduleSave(path)
    }
  }

  /** The note's card has words its file does not hold. */
  private differs(path: string): boolean {
    if (!this.host.editable()) return false
    const card = this.cardOf(path)
    return card !== undefined && this.ahead(card)
  }

  /** The card has words its note's file does not hold, whether or not they can be written now. */
  private ahead(card: NoteCard): boolean {
    const s = this.notes.get(card.noteFile)
    return s !== undefined && s.content !== null && !s.missing && !this.pending.has(card.id) && this.markdownOf(card, s) !== s.content
  }

  /**
   * The Markdown a card's words write over the file as last read; Restore's words before exactly, while the card
   * shows them. Restore comes first: the file may show the same words and still not hold the same bytes.
   */
  private markdownOf(card: NoteCard, s: NoteState): string {
    const r = s.restore
    if (r && markdownOfBlocks(card.blocks, card.font, r.doc) === r.content) return r.content
    return markdownOfBlocks(card.blocks, card.font, s.doc)
  }

  /**
   * The note's card (N4: a board shows a note on one card at most). A copy waiting for a file of its own
   * (S9) is not it. Should a board the editor could not split (one opened read-only) hold several, the
   * first is the note's card and the others keep the words they were stored with.
   */
  private cardOf(path: string): NoteCard | undefined {
    return this.host.cards().find((c) => c.noteFile === path && !this.pending.has(c.id))
  }

  private chain(path: string, work: () => Promise<void>): Promise<void> {
    const next = (this.chains.get(path) ?? Promise.resolve()).then(work, work).catch((e: unknown) => console.error('Yuriful could not finish with a note:', e))
    this.chains.set(path, next)
    void next.then(() => {
      if (this.chains.get(path) === next) this.chains.delete(path)
    })
    return next
  }

  /** S1, S8: a note the board names now and did not before. */
  private appeared(path: string) {
    const known = this.notes.get(path)
    if (known && known.content !== null && !this.binned.has(path)) return
    if (!known) this.notes.set(path, freshState(path))
    void this.chain(path, async () => {
      const binId = this.binned.get(path)
      if (binId !== undefined && this.named.has(path) && this.host.editable()) {
        this.binned.delete(path)
        const back = await this.host.api.restore(binId).catch(() => null)
        if (back?.ok) {
          this.owned.add(back.path)
          if (back.path !== path) {
            // The name was taken meanwhile: the cards follow the file to its new name.
            const s = this.notes.get(path)
            this.notes.delete(path)
            if (s) this.notes.set(back.path, { ...s, path: back.path })
            this.named.delete(path)
            this.named.add(back.path)
            this.host.repoint(path, back.path)
            await this.read(back.path)
            return
          }
        }
      }
      await this.read(path)
    })
  }

  /** S7: a note the board no longer names. */
  private gone(path: string, reason: NoteChangeReason) {
    const s = this.notes.get(path)
    const t = this.saveTimers.get(path)
    if (t) clearTimeout(t)
    this.saveTimers.delete(path)
    if (this.unsaved.delete(path)) this.host.changed()
    const bin = this.host.editable() && s?.missing !== true && (reason !== 'history' || this.owned.has(path))
    if (!bin) return
    void this.chain(path, async () => {
      if (this.named.has(path)) return // back already (an Undo straight after)
      const answer = await this.host.api.remove(path, { onlyIfUnreferenced: true, ...(this.host.boardFile() !== null && { ignoreBoard: this.host.boardFile()! }) }).catch(() => null)
      if (this.disposed) return
      if (!answer?.ok) {
        // The file stays where it is; a delete says why (Undo and Redo stay quiet).
        if (reason === 'history' || answer?.error === 'not-found') return
        const name = noteBaseName(path)
        if (!answer) this.host.notify('error', `Couldn’t move ${name} to the bin: Yuriful can’t be reached.`)
        else if (answer.error === 'busy') this.host.notify('error', `${name} is open in another program and stayed in notes/.`)
        else this.host.notify('error', `Couldn’t move ${name} to the bin: ${noteRefusalSentence(answer, noteStem(name))}`)
        return
      }
      if (!answer.binned) return
      if (s) s.news++
      this.binned.set(path, answer.binId)
      this.owned.add(path)
      if (reason !== 'history') this.host.notify('info', `${noteBaseName(path)} moved to the bin`, true)
      if (this.named.has(path)) this.appeared(path) // came back while it was being binned
    })
  }

  /** S1: reads the file and shows it on the note's card. */
  private async read(path: string): Promise<void> {
    let answer
    try {
      answer = await this.host.api.read(path)
    } catch {
      if (!this.disposed && this.named.has(path)) setTimeout(() => void this.chain(path, () => this.read(path)), RETRY_MS)
      return
    }
    if (this.disposed) return
    const s = this.notes.get(path) ?? freshState(path)
    this.notes.set(path, s)
    if (!answer.ok) {
      if (answer.error === 'not-found' || answer.error === 'bad-path') this.lost(s)
      else if (this.named.has(path)) setTimeout(() => void this.chain(path, () => this.read(path)), RETRY_MS)
      this.host.changed()
      return
    }
    s.missing = false
    s.news++
    if (s.content !== null && s.revision === answer.revision) return this.host.changed()
    if (s.content !== null && (this.localChange(path) !== null || this.editing(path))) return this.mergeOutside(path, answer.content, answer.revision)
    this.take(path, answer.content, answer.revision)
    this.host.changed()
  }

  /** The Markdown of the note's card when it differs from its file, or null. */
  private localChange(path: string): string | null {
    const s = this.notes.get(path)
    const card = this.cardOf(path)
    if (!s || s.content === null || !card) return null
    const markdown = this.markdownOf(card, s)
    return markdown !== s.content ? markdown : null
  }

  /** The note's card is being typed into. */
  private editing(path: string): boolean {
    return this.cardOf(path)?.editing === true
  }

  /** The Markdown of the note's card when it is edited or differs from its file, as it is now; null otherwise. */
  private liveLocal(path: string): string | null {
    const s = this.notes.get(path)
    const card = this.cardOf(path)
    if (!s || s.content === null || !card) return null
    const markdown = this.markdownOf(card, s)
    return card.editing || markdown !== s.content ? markdown : null
  }

  /** The tab learnt that the file holds `content` at `revision`. */
  private holds(s: NoteState, content: string, revision: string) {
    s.content = content
    s.doc = readNoteMarkdown(content)
    s.revision = revision
    s.news++
  }

  /** The tab learnt that the file is not there. */
  private lost(s: NoteState) {
    s.missing = true
    s.news++
  }

  /** The file holds `content` at `revision`: the note's card shows that, in every history step (S1, S4, N1). */
  private take(path: string, content: string, revision: string) {
    const s = this.notes.get(path)
    if (!s) return
    this.holds(s, content, revision)
    s.missing = false
    s.restore = null
    this.show(path, s.doc!)
  }

  /**
   * The note's card shows `doc`, an edited card as a change outside its own history; so does the card in
   * every history step and in the scene an open gesture or crop began from (N1).
   */
  private show(path: string, doc: NoteDocument, marked: readonly string[] = []) {
    const card = this.cardOf(path)
    if (card) {
      const blocks = noteDocToBlocks(doc, card.font)
      if (card.editing) this.host.mergeIntoEdit(card.id, blocks, marked)
      else if (markdownOfBlocks(card.blocks, card.font, doc) !== doc.source) this.host.showBlocks(card.id, blocks)
    }
    this.host.mapHistory(
      (rec) => rec.noteFile === path,
      (rec) => {
        const blocks = noteDocToBlocks(doc, rec.font)
        return JSON.stringify(blocksOfText(rec)) === JSON.stringify(blocks) ? rec : withBlocks(rec, blocks)
      },
    )
  }

  // ---- saving (S2, S3)

  private mark(path: string) {
    if (this.unsaved.has(path)) return
    this.unsaved.add(path)
    this.host.changed()
  }

  /** Once the file holds the card's words, or no card has any for it, nobody waits for it any more. */
  private settle(path: string) {
    if (this.differs(path) || !this.unsaved.delete(path) || this.disposed) return
    this.host.changed()
  }

  private scheduleSave(path: string) {
    this.mark(path)
    const t = this.saveTimers.get(path)
    if (t) clearTimeout(t)
    this.saveTimers.set(
      path,
      setTimeout(() => {
        this.saveTimers.delete(path)
        this.queueSave(path)
      }, NOTE_SAVE_DELAY_MS),
    )
  }

  private queueSave(path: string) {
    if (this.differs(path)) this.mark(path)
    void this.chain(path, () => this.save(path).finally(() => this.settle(path)))
  }

  private async save(path: string): Promise<void> {
    const s = this.notes.get(path)
    if (!s || s.content === null || s.revision === null || s.missing || this.disposed || !this.host.editable()) return
    const local = this.localChange(path)
    if (local === null) return
    // S5: the first save of an edit keeps the file as the edit found it, to tell the edit's typing apart.
    if (s.editBase === null && this.editing(path)) s.editBase = s.content
    let answer
    try {
      answer = await this.host.api.save(path, local, s.revision)
    } catch {
      this.failed(path, 'Yuriful can’t be reached.')
      return
    }
    if (this.disposed) return
    if (answer.ok) {
      this.failures.delete(path)
      this.holds(s, local, answer.revision)
      s.restore = null
      // A change made since goes in the next save.
      if (this.differs(path)) this.scheduleSave(path)
      return
    }
    // S3: merged with the card's words as they are now, not as they were sent (typing while the save was out stays).
    if (answer.error === 'conflict') return this.mergeOutside(path, answer.content, answer.revision)
    if (answer.error === 'not-found') {
      this.lost(s)
      this.endEditOf(path)
      this.host.changed()
      return
    }
    this.failed(path, noteRefusalSentence(answer, noteStem(noteBaseName(path))))
  }

  /** The edit of the note's card ends, if it is edited. */
  private endEditOf(path: string) {
    const card = this.cardOf(path)
    if (card?.editing) this.host.endEdit(card.id)
  }

  private failed(path: string, why: string) {
    const tries = (this.failures.get(path) ?? 0) + 1
    this.failures.set(path, tries)
    if (this.disposed) return
    if (tries === 1) this.host.notify('error', `Couldn’t save ${noteBaseName(path)}: ${why}`)
    if (tries === NOTE_TRIES) this.host.changed()
    setTimeout(() => (this.differs(path) ? this.queueSave(path) : this.settle(path)), RETRY_MS)
  }

  /**
   * S3, S5: `external` (at `revision`) merged with the card's words as it is now, over the file as
   * the edit found it (`editBase`) or else as last read, shown and saved.
   */
  private mergeOutside(path: string, external: string, revision: string) {
    const s = this.notes.get(path)
    if (!s || s.content === null) return
    const local = this.liveLocal(path)
    const base = s.editBase ?? s.content
    const merged = local !== null && local !== base ? mergeNoteLines(base, local, external) : null
    this.holds(s, external, revision)
    s.missing = false
    s.restore = null
    // The edit's typing is now told apart from the file as this merge found it.
    if (this.editing(path)) s.editBase = external
    const text = merged?.text ?? external
    s.marked = merged ? merged.lines.filter((l) => l.changedOutside).map((l) => shownLine(l.text)).filter((l) => l !== '') : []
    const mergedDoc = readNoteMarkdown(text)
    // History takes the outside words; the card takes the merge, which is then saved over them.
    this.show(path, mergedDoc, s.marked)
    this.host.mapHistory(
      (rec) => rec.noteFile === path,
      (rec) => withBlocks(rec, noteDocToBlocks(s.doc!, rec.font)),
    )
    this.host.changed()
    if (text !== external) this.queueSave(path)
  }

  // ---- what the live link tells (S4 to S6)

  /**
   * Reads every note of the board again, for what the live link could not tell while it was broken, and takes
   * what it finds as if it had been told. The read is outside the note's queue, so a slow answer never holds back
   * a save. Its answer is used in the queue, and only if nothing has made it out of date since it asked
   * (`NoteState.news`): words this tab wrote or was told of meanwhile are never replaced by older ones, and of
   * several looks only the newest counts. False when a note could not be read.
   */
  async reread(): Promise<boolean> {
    const read = await Promise.all([...this.named].map(async (path) => {
      // The answer to a save already sent would make this one look out of date.
      await this.chains.get(path)
      const s = this.notes.get(path)
      const news = s && ++s.news
      const answer = await this.host.api.read(path).catch(() => null)
      if (this.disposed || !answer || (!answer.ok && answer.error !== 'not-found' && answer.error !== 'bad-path')) return false
      await this.chain(path, async () => {
        if (this.notes.get(path) !== s || s?.news !== news) return
        if (answer.ok) this.changedOutside(path, answer.content, answer.revision)
        else this.goneOutside(path)
      })
      return true
    }))
    return read.every(Boolean)
  }

  heard(message: LiveNoteMessage): { renamed?: { from: string; to: string; updatedBoards: string[] } } {
    if (this.disposed) return {}
    // Also when it only confirms what the tab knows: an answer asked for before it is out of date.
    for (const path of message.type === 'note-renamed' ? [message.from, message.to] : 'path' in message ? [message.path] : []) {
      const s = this.notes.get(path)
      if (s) s.news++
    }
    if (message.type === 'note-changed') {
      const s = this.notes.get(message.path)
      if (!s || (s.revision === message.revision && !s.missing)) return {}
      void this.chain(message.path, async () => this.changedOutside(message.path, message.content, message.revision))
      return {}
    }
    if (message.type === 'note-deleted' || (message.type === 'note-renamed' && message.updatedBoards === undefined)) {
      this.goneOutside(message.type === 'note-deleted' ? message.path : message.from)
      return {}
    }
    if (message.type === 'note-renamed') return { renamed: { from: message.from, to: message.to, updatedBoards: message.updatedBoards ?? [] } }
    return {}
  }

  private goneOutside(path: string) {
    const s = this.notes.get(path)
    if (!s || s.missing) return
    this.lost(s)
    s.outside = null
    s.editBase = null
    this.endEditOf(path)
    // Rule 69: the board keeps the words the cards show now as their last known words.
    if (this.host.editable()) this.host.persist()
    this.host.changed()
  }

  private changedOutside(path: string, content: string, revision: string) {
    const s = this.notes.get(path)
    if (!s || this.disposed) return
    if (s.revision === revision && !s.missing) return
    if (s.content === null) {
      this.take(path, content, revision)
      this.host.changed()
      return
    }
    const wasMissing = s.missing
    if (this.localChange(path) !== null || this.editing(path)) return this.mergeOutside(path, content, revision)
    const before = s.content
    this.take(path, content, revision)
    if (!wasMissing && before !== content) s.outside = { before, after: content, at: this.host.now() }
    // Rule 69: the board stores the new words as the card's last known ones (no history step).
    if (this.host.editable()) this.host.persist()
    this.host.changed()
  }

  /** X2. The vault has changed only the named targets. Rebase saved Markdown and
   * the open edit's base the same way. A different disk edit still fails the revision check. */
  linksRenamed(changes: readonly WikiRename[]) {
    for (const s of this.notes.values()) {
      if (s.content === null || s.missing) continue
      const content = rewriteWikiMarkdown(s.content, changes)
      if (content !== s.content) this.holds(s, content, textRevision(content))
      if (s.editBase !== null) s.editBase = rewriteWikiMarkdown(s.editBase, changes)
    }
  }

  /** T9: the note `from` is now `to`; what the tab knows of it follows. True when the board had a card of it. */
  renamed(from: string, to: string): boolean {
    const s = this.notes.get(from)
    if (s) {
      this.notes.delete(from)
      this.notes.set(to, { ...s, path: to })
    }
    if (this.owned.delete(from)) this.owned.add(to)
    const had = this.named.delete(from)
    if (had) this.named.add(to)
    if (this.unsaved.delete(from)) this.scheduleSave(to)
    // N5: a note renamed before its first read answered is read at its new name (the old one is gone).
    if (had && this.unread(to)) void this.chain(to, () => this.read(to))
    return had
  }

  /** Rule 67: the words before the outside change come back (the caller shows them as an edit). */
  outsideBefore(path: string): string | null {
    return this.notes.get(path)?.outside?.before ?? null
  }

  /** Rule 67: Restore is about to show the words before; while a card shows exactly them, they are written back byte for byte. */
  restoring(path: string) {
    const s = this.notes.get(path)
    if (s?.outside) s.restore = { content: s.outside.before, doc: readNoteMarkdown(s.outside.before) }
  }

  dismissOutside(path: string) {
    const s = this.notes.get(path)
    if (!s?.outside) return
    s.outside = null
    this.host.changed()
  }

  /** An edit ended: the merge marks go, and its change is saved at once. */
  editEnded(path: string) {
    const s = this.notes.get(path)
    if (s && s.marked.length > 0) s.marked = []
    // The edit's base goes once its last save is done (a save still out keeps telling its typing apart).
    void this.flush(path).then(() => {
      const now = this.notes.get(path)
      if (now && !this.editing(path)) now.editBase = null
    })
  }

  /** A note restored from the bin by the picker (T10): a missing card of it is read again. */
  revive(path: string) {
    const s = this.notes.get(path)
    if (!s?.missing || !this.named.has(path)) return
    void this.chain(path, () => this.read(path))
  }
}
