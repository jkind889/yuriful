import { noteFileFontProblem, noteFontProblem, styleOf, targetOf } from './style.ts'
import { valuesEqual } from '../doc.ts'
import type { BoardState } from '../ops.ts'
import { cardOfNote } from '../notes/index.ts'
import type { FrameRecord, ObjectRecord } from '../types.ts'
import {
  additionName,
  additionNamed,
  captionOfImage,
  findRecord,
  labelOf,
  markdownOfText,
  nameOf as nameOfRecord,
  placeTarget,
  positionChange,
  positionSawOf,
} from './shared.ts'
import type { Addition } from './shared.ts'
import type { DeleteItem, ItemStatus, PositionSaw, Proposal, ProposalItem } from './types.ts'

/**
 * Whether a stored proposal item is still current (agent canvas Slice 7, rules A6 to A10, A25, A26, T1,
 * T3, T7, T8). Pure: nothing here changes the board or the proposal (A3).
 */

type Images = ReadonlyMap<string, string | null> | undefined

/** What a reference of an item stands for on the live board. */
type RefState =
  | { kind: 'live'; rec: FrameRecord | ObjectRecord }
  | { kind: 'pending'; item: Addition }
  | { kind: 'gone'; name: string }
  | { kind: 'not-added'; item: Addition }

/** A thing an item refers to, named from the label T1 kept, else the live record, else its id. */
function nameFor(item: ProposalItem, id: string, board: BoardState, imageFiles: Images): string {
  const label = labelOf(item, id)
  if (label !== undefined) return label
  const live = findRecord(board, id)
  return live ? nameOfRecord(live, board, imageFiles) : id
}

/** A stored id or a `#name` of the same proposal, on `board` (A26, T3). */
function refState(ref: string, item: ProposalItem, proposal: Proposal, board: BoardState, imageFiles: Images): RefState {
  if (ref.startsWith('#')) {
    const added = additionNamed(proposal, ref)
    if (!added) return { kind: 'gone', name: ref }
    if (!added.outcome) return { kind: 'pending', item: added }
    if (added.outcome.state === 'rejected') return { kind: 'not-added', item: added }
    const made = added.outcome.made !== undefined ? findRecord(board, added.outcome.made) : undefined
    return made ? { kind: 'live', rec: made } : { kind: 'gone', name: additionName(added) }
  }
  const rec = findRecord(board, ref)
  return rec ? { kind: 'live', rec } : { kind: 'gone', name: nameFor(item, ref, board, imageFiles) }
}

const outOfDate = (why: string, yours?: string): ItemStatus => ({ state: 'out-of-date', why, ...(yours !== undefined && { yours }) })

const POSITION_SENTENCE = { resized: 'was resized since.', turned: 'was turned since.', moved: 'was moved since.' } as const

/** A target that must still be there, unlocked, with the Position group it had (move, resize). */
function positionStatus(id: string, saw: PositionSaw, item: ProposalItem, board: BoardState, imageFiles: Images): ItemStatus | null {
  const name = nameFor(item, id, board, imageFiles)
  const rec = findRecord(board, id)
  if (!rec) return outOfDate(`${name} is gone.`)
  if (rec.locked) return outOfDate(`${name} was locked since.`)
  const change = positionChange(saw, rec)
  return change ? outOfDate(`${name} ${POSITION_SENTENCE[change]}`) : null
}

const WORDS_FIELDS = ['text', 'blocks', 'spans', 'headings', 'noteFile'] as const
const LOOK_FIELDS = ['color', 'font', 'align', 'surface'] as const
const PICTURE_FIELDS = ['assetId'] as const
const CAPTION_FIELDS = ['captionOf', 'captionSide', 'captionPosition', 'captionBackground'] as const

/** A6 for `delete`: the sentence of the first compared group that differs, in the order position, words, look, picture, caption. */
function deleteStatus(item: DeleteItem, board: BoardState, noteWords: (file: string) => string | null, imageFiles: Images): ItemStatus {
  const name = nameFor(item, item.item, board, imageFiles)
  const rec = board.objects.find((o) => o.id === item.item)
  if (!rec) return outOfDate(`${name} is gone.`)
  if (rec.locked) return outOfDate(`${name} was locked since.`)
  const change = positionChange(positionSawOf(item.saw), rec)
  if (change) return outOfDate(`${name} ${POSITION_SENTENCE[change]}`)
  const was = item.saw as unknown as Record<string, unknown>
  const now = rec as unknown as Record<string, unknown>
  const differs = (keys: readonly string[]) => keys.some((k) => !valuesEqual(was[k], now[k]))
  const fileWords = rec.type === 'text' && rec.noteFile !== undefined ? safeNoteWords(noteWords, rec.noteFile) : null
  if (differs(WORDS_FIELDS) || (rec.type === 'text' && rec.noteFile !== undefined && fileWords !== (item.sawNoteWords ?? null))) return outOfDate(`${name} was edited since.`)
  if (differs(LOOK_FIELDS)) return outOfDate(`${name} was restyled since.`)
  if (differs(PICTURE_FIELDS)) return outOfDate(`${name}'s picture was replaced since.`)
  if (differs(['pins'])) return outOfDate(`${name}'s annotations changed since.`)
  if (differs(CAPTION_FIELDS)) return outOfDate(`${name}'s caption was changed since.`)
  // F1: a picture's caption goes with it, so it is the picture's fifth group: added, removed or changed.
  if (rec.type !== 'text' && item.sawCaption !== undefined) {
    const caption = captionOfImage(board, rec.id)
    const saw = item.sawCaption
    if (!caption || !saw) return caption || saw ? outOfDate(`${name}'s caption was changed since.`) : { state: 'pending' }
    if (caption.locked && !saw.locked) return outOfDate(`${name}'s caption was locked since.`)
    if (caption.id !== saw.id || !valuesEqual(comparedOf(caption), comparedOf(saw))) return outOfDate(`${name}'s caption was changed since.`)
  }
  return { state: 'pending' }
}

/** The fields A6 compares, without those it never does (`code`, `frameId`, `drawnHeight`) and `locked`, checked apart. */
function comparedOf(rec: ObjectRecord): Record<string, unknown> {
  const out: Record<string, unknown> = { ...rec }
  for (const k of ['code', 'frameId', 'drawnHeight', 'locked']) delete out[k]
  return out
}

function safeNoteWords(noteWords: (file: string) => string | null, file: string): string | null {
  try {
    const words = noteWords(file)
    return typeof words === 'string' ? words : null
  } catch {
    return null
  }
}

/** The sentence of an addition whose place is gone (A9, P10). */
const fallbackNote = (name: string) => `${name} is gone, so this goes beside everything else.`

/**
 * The live status of one proposal item against `board` (A7): `pending` (with the fallback sentence of A9
 * when its place is gone), `accepted`, `rejected`, or `out-of-date` with one sentence (and, for changed
 * words, `yours`). `imageFiles` names an image with no caption by its file (T2) where no label was kept.
 */
export function statusOf(
  item: ProposalItem,
  proposal: Proposal,
  board: BoardState,
  noteWords: (file: string) => string | null,
  imageFiles?: ReadonlyMap<string, string | null>,
): ItemStatus {
  if (item.outcome) return { state: item.outcome.state }
  switch (item.kind) {
    case 'add-text':
    case 'add-image':
    case 'add-video':
    case 'add-frame': {
      // N4: a board shows a note on one card at most.
      if (item.kind === 'add-text' && item.note !== undefined && cardOfNote(board.objects, item.note)) return outOfDate(`${item.note} was added to this board since.`)
      if (item.kind === 'add-text' && item.note && item.font) {
        const problem = noteFileFontProblem(safeNoteWords(noteWords, item.note) ?? '', item.font)
        if (problem) return outOfDate(problem)
      }
      if (!item.place) return { state: 'pending' }
      const st = refState(placeTarget(item.place).ref, item, proposal, board, imageFiles)
      if (st.kind === 'gone') return { state: 'pending', note: fallbackNote(st.name) }
      if (st.kind === 'not-added') return { state: 'pending', note: fallbackNote(additionName(st.item)) }
      return { state: 'pending' }
    }
    case 'add-wire': {
      const ends = [item.from, item.to].map((ref) => refState(ref, item, proposal, board, imageFiles))
      for (const st of ends) {
        if (st.kind === 'not-added') return outOfDate('The frame was not added.')
        if (st.kind === 'gone') return outOfDate('The frame is gone.')
      }
      const [from, to] = ends
      if (from?.kind === 'live' && to?.kind === 'live' && (board.wires ?? []).some((w) => w.fromFrameId === from.rec.id && w.toFrameId === to.rec.id)) {
        return outOfDate('These frames are already joined.')
      }
      return { state: 'pending' }
    }
    case 'move': {
      for (const id of item.items) {
        const saw = item.saw[id]
        const st = saw ? positionStatus(id, saw, item, board, imageFiles) : outOfDate(`${nameFor(item, id, board, imageFiles)} is gone.`)
        if (st) return st
      }
      const target = placeTarget(item.place)
      const st = refState(target.ref, item, proposal, board, imageFiles)
      if (st.kind === 'not-added') return outOfDate(target.how === 'in' ? 'The frame was not added.' : `${additionName(st.item)} was not added.`)
      if (st.kind === 'gone') return outOfDate(target.how === 'in' ? 'The frame is gone.' : `${st.name} is gone.`)
      return { state: 'pending' }
    }
    case 'style': {
      const name = nameFor(item, item.item, board, imageFiles)
      const rec = findRecord(board, item.item)
      if (!rec || ('type' in rec && rec.type !== 'text') || targetOf(rec) !== item.target) return outOfDate(`${name} is gone or changed type.`)
      if (rec.locked) return outOfDate(`${name} was locked since.`)
      if (!valuesEqual(styleOf(rec), item.saw)) return outOfDate(`The style of ${name} has changed.`)
      const problem = noteFontProblem(rec, item.style, file => safeNoteWords(noteWords, file))
      if (problem) return outOfDate(problem)
      return { state: 'pending' }
    }
    case 'resize':
      return positionStatus(item.item, item.saw, item, board, imageFiles) ?? { state: 'pending' }
    case 'words': {
      const name = nameFor(item, item.item, board, imageFiles)
      const rec = board.objects.find((o) => o.id === item.item)
      if (!rec || rec.type !== 'text') return outOfDate(`${name} is gone.`)
      if (rec.locked) return outOfDate(`${name} was locked since.`)
      if (rec.noteFile === undefined) {
        const current = markdownOfText(rec)
        return current === item.saw ? { state: 'pending' } : outOfDate(`${name} was edited since.`, current)
      }
      const file = safeNoteWords(noteWords, rec.noteFile)
      if (file === null) return outOfDate(`${rec.noteFile} is missing, so its words cannot be changed.`)
      // F2: the card's own words may be newer than the file; either changing puts the item out of date,
      // and when the card's changed, they are the person's words shown beside the proposed ones.
      const card = markdownOfText(rec)
      const cardChanged = item.sawCard !== undefined && card !== item.sawCard
      if (cardChanged) return outOfDate(`${name} was edited since.`, card)
      return file === item.saw ? { state: 'pending' } : outOfDate(`${name} was edited since.`, file)
    }
    case 'delete':
      return deleteStatus(item, board, noteWords, imageFiles)
    case 'caption': {
      const image = board.objects.find((o) => o.id === item.image)
      if (!image || image.type === 'text') return outOfDate(`${nameFor(item, item.image, board, imageFiles)} is gone.`)
      if (image.locked) return outOfDate(`${nameFor(item, item.image, board, imageFiles)} was locked since.`)
      // The image is named as it is now: its caption, the thing that changed, is part of its name.
      const name = nameOfRecord(image, board, imageFiles)
      const caption = captionOfImage(board, image.id)
      if (caption?.locked) return outOfDate(`${name}'s caption was locked since.`)
      const now = caption ? markdownOfText(caption) : null
      return now === item.saw ? { state: 'pending' } : outOfDate(`${name}'s caption was changed since.`, now ?? '')
    }
  }
}

/** How a frame, a text or an image is named in proposal sentences (A10, T2). */
export function nameOf(record: FrameRecord | ObjectRecord, board: BoardState, imageFiles?: ReadonlyMap<string, string | null>): string {
  return nameOfRecord(record, board, imageFiles)
}
