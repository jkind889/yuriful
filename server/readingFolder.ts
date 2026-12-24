/// <reference types="node" />
/**
 * Reading a Yuriful folder (agent canvas Slice 4, rules R20 to R30 in
 * docs/agent-canvas-slice-4-plan.md): the one copy of the rules that the command (`readingCommand.ts`)
 * and the agent tools (`readingTools.ts`) both go through. Each asks `answer` for one of the four
 * readings and gets back either the text the command prints or the sentence it refuses with. The
 * vault writes each board's reading file (`readingFile.ts`) with `markdownOf`, the same code `read`
 * prints a whole board with. Node only.
 *
 * It reads the folder's files directly, whether or not Yuriful is running on it, and writes nothing
 * at all (R28): no board, no history, no mark, nothing under `.yuriful/`, no temporary file. It
 * never opens the folder as a vault (`Vault.open` makes folders and takes the device's name); it
 * lists `boards/` and `assets/` and reads each board file once, as it is on disk now (R30). Reading a
 * board, or one part of it, also reads the notes its cards name, and `find` reads every note in
 * `notes/` (Slice 5, N11, T11), never following a link out of `notes/`. Nothing is kept from one
 * answer to the next.
 */
import fs from 'node:fs'
import { readCompanion } from './imageCompanion.ts'
import path from 'node:path'
import { readBoardFile } from '../src/model/boardFile.ts'
import { createEmptyDoc, referencedAssetIds } from '../src/model/doc.ts'
import { boardToMarkdown } from '../src/model/reading/boardToMarkdown.ts'
import { FIND_LIMIT, findIn, hitsToMarkdown, parseQuery } from '../src/model/reading/find.ts'
import type { FindBoard, FoundHits } from '../src/model/reading/find.ts'
import { readingOrderOf } from '../src/model/reading/order.ts'
import { boardsToMarkdown, countsOf, outlineOf, partOf, whichBoard } from '../src/model/reading/readingViews.ts'
import type { BoardRow } from '../src/model/reading/readingViews.ts'
import type { BoardState } from '../src/model/ops.ts'
import type { BoardDoc } from '../src/model/types.ts'
import { findImageFiles, imageTypeOfFileName } from '../src/model/vaultNames.ts'
import { listNames, readWaiting } from './files.ts'
import { sha256Hex } from './previewGate.ts'
import { noteKey, readSafeNoteFile, realNotesFolder, walkSafeNotesDir } from './notes.ts'

/** What is asked of a folder. `board` is named as R25 names one, `item` as R23 does, `query` is the words of R24 as one string. */
export type Reading =
  | { command: 'boards' }
  | { command: 'outline'; board: string }
  | { command: 'read'; board: string; item?: string }
  | { command: 'find'; query: string }

/** The text the command prints (ending in its line feed), or the sentence it refuses with (without one). */
export type Answer = { ok: true; text: string } | { ok: false; sentence: string }

/** A refusal: its message is the sentence, with no line feed at its end. */
export class Refusal extends Error {}

const BOARD_EXT = '.board.jsonl'
/** How long a board file another program holds is waited for (the vault's own wait, rule 24 of Slice 2). */
const HELD_WAIT_MS = 2000

/** One board file as it is on disk now. */
type Board =
  | { file: string; changed: number; state: 'ok'; id: string; rev: string; doc: BoardDoc }
  | { file: string; changed: number; state: 'newer' | 'unreadable' }

/** R29: a folder with a `boards` or `.yuriful` folder in it, looked at without touching anything. Gives its full path. */
export function checkFolder(given: string): string {
  const folder = path.resolve(given)
  const name = path.basename(folder) || given
  let isVault = false
  try {
    isVault = fs.statSync(folder).isDirectory() && fs.readdirSync(folder, { withFileTypes: true }).some((e) => e.isDirectory() && ['boards', '.yuriful'].includes(e.name.toLowerCase()))
  } catch {
    /* not there, or not a folder that can be listed */
  }
  if (!isVault) throw new Refusal(`${name} is not a Yuriful folder.`)
  return folder
}

/** Every board file in `boards/`, each read once (R30). In `boards/`, only files ending in `.board.jsonl` whose names do not start with a dot are boards. */
async function readBoards(folder: string): Promise<Board[]> {
  const dir = path.join(folder, 'boards')
  const boards: Board[] = []
  for (const file of listNames(dir).filter((n) => n.endsWith(BOARD_EXT) && !n.startsWith('.'))) {
    const full = path.join(dir, file)
    let changed: number
    let bytes: Buffer | null | 'busy'
    try {
      changed = fs.statSync(full).mtimeMs
      bytes = await readWaiting(full, HELD_WAIT_MS)
    } catch {
      bytes = 'busy'
      changed = 0
    }
    if (bytes === null) continue // gone since the folder was listed
    if (bytes === 'busy') {
      boards.push({ file, changed, state: 'unreadable' })
      continue
    }
    const text = bytes.toString('utf8')
    const read = readBoardFile(text)
    if (read.ok) boards.push({ file, changed, state: 'ok', id: read.meta.id, rev: sha256Hex(text), doc: docOf(read.board) })
    else boards.push({ file, changed, state: read.reason })
  }
  return boards
}

/** An image's asset id to its file in `assets/`, as the vault matches them. */
const imageFilesOf = (doc: BoardDoc, assets: readonly string[]) => findImageFiles(referencedAssetIds(doc.objects), assets)

/** A board as a board file holds it, as the document the reading functions take. */
export const docOf = (board: BoardState): BoardDoc => ({ ...createEmptyDoc(), ...board })

/** What the reading form of one board is made from (R8 to R19): its file's name, its images as found among the names in `assets/`, and the order. */
const detailsIn = (folder?:string) => (name:string) => folder && imageTypeOfFileName(name)
  ? readCompanion(folder,name) : {owner:'',agent:'',source:'',colours:[]}
const optionsOf = (file: string, doc: BoardDoc, assets: readonly string[], folder?: string) => ({ file,
  details: detailsIn(folder), imageFiles: imageFilesOf(doc, assets), order: readingOrderOf(doc) })

/**
 * What a board gives (R8 to R19): the reading form of the board `doc` held in the board file `file`,
 * `assets` being the names in `assets/`. The one copy of it: the vault writes it as the board's reading
 * file (R31, `readingFile.ts`), and `read <board>` prints it with each note card's words read now added
 * (T11). In the reading file a note card stays one line naming its file and its first line, so the file
 * is never out of date after a note is edited while Yuriful is closed.
 */
export function markdownOf(file: string, doc: BoardDoc, assets: readonly string[], folder?: string): string {
  return boardToMarkdown(doc, optionsOf(file, doc, assets, folder))
}

/** The board a name means (R25), refused when it cannot be read (R20). */
function chosen(boards: readonly Board[], wanted: string): Extract<Board, { state: 'ok' }> {
  const which = whichBoard(boards.map((b) => ({ file: b.file, title: b.state === 'ok' ? b.doc.title : null })), wanted)
  if (!which.found) throw new Refusal(which.message)
  const board = boards.find((b) => b.file === which.file)!
  if (board.state !== 'ok') {
    throw new Refusal(board.state === 'unreadable' ? `\`${board.file}\` cannot be read as a board.` : `\`${board.file}\` was written by a newer Yuriful than this one.`)
  }
  return board
}

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** The `noteFile` of every note card of `docs` (T11). */
const noteFilesOf = (docs: readonly BoardDoc[]): string[] =>
  docs.flatMap((doc) => doc.objects.flatMap((o) => (o.type === 'text' && o.noteFile !== undefined ? [o.noteFile] : [])))

/**
 * T11: the words of every note the cards of `docs` name, read from `notes/` now, by `noteFile`. A note
 * that is missing, held, larger than 256 KB or reached through a link leading out of `notes/` is left
 * out, and its card is read from the words it last showed. Writes nothing.
 */
export function noteContentsOf(folder: string, docs: readonly BoardDoc[]): Map<string, string> {
  const contents = new Map<string, string>()
  const realNotes = realNotesFolder(folder)
  if (realNotes === null) return contents
  for (const noteFile of noteFilesOf(docs)) {
    if (contents.has(noteFile)) continue
    const text = readSafeNoteFile(realNotes, noteFile)
    if (text !== null) contents.set(noteFile, text)
  }
  return contents
}

/**
 * P12: the `noteFile` of every note card of `docs` whose words `noteContentsOf` could not read, so an
 * agent is told the file is missing and the words are the last known ones. This is the same test a
 * proposal to change the note's words is refused by.
 */
export function missingNotesOf(docs: readonly BoardDoc[], contents: ReadonlyMap<string, string>): Set<string> {
  return new Set(noteFilesOf(docs).filter((noteFile) => !contents.has(noteFile)))
}

/** A note in `notes/` that no card of a readable board names, whose words or path hold all the terms (N11). */
export interface NoteHit {
  /** Its path under `notes/`. */
  path: string
  /** The first line of its words that holds one of the terms, as R26 writes a hit's line; empty when only its path holds them all. */
  line: string
}

/** The note card each note on no board is searched as, so that a note is found by the same rule as a card. */
function noteSearchBoard(rel: string, changed: number, content: string): FindBoard {
  const card: BoardDoc['objects'][number] = { type: 'text', id: 'note', left: 0, top: 0, angle: 0, text: '', fontSize: 16, width: 200, noteFile: rel }
  return { file: rel, id: rel, changed, doc: { ...createEmptyDoc(), title: rel.replace(/\.md$/i, ''), objects: [card] }, imageFiles: new Map(), noteContents: new Map([[rel, content]]) }
}

/**
 * N11: the notes in `notes/` that no readable board places, searched by the rule of R24 (through
 * `findIn`, as a card holding the note and titled with its path): most recently changed first, one
 * hit per note, its words preferred to its path. At most `limit`. Writes nothing.
 */
function findInLooseNotes(folder: string, placed: readonly string[], query: string, limit: number): { hits: NoteHit[]; more: boolean } {
  const realNotes = realNotesFolder(folder)
  if (realNotes === null) return { hits: [], more: false }
  const onBoards = new Set(placed.map(noteKey))
  const searched: FindBoard[] = []
  for (const f of walkSafeNotesDir(realNotes)) {
    if (onBoards.has(noteKey(f.rel))) continue
    const content = readSafeNoteFile(realNotes, f.rel)
    if (content !== null) searched.push(noteSearchBoard(f.rel, f.stat.mtimeMs, content))
  }
  const found = findIn(searched, query, { orderOf: readingOrderOf, limit: Number.MAX_SAFE_INTEGER })
  // findIn gives a note's path (its "title") before its words; the words win.
  const byNote = new Map<string, NoteHit>()
  for (const hit of found.hits) {
    if (hit.kind === 'text') byNote.set(hit.file, { path: hit.file, line: hit.line })
    else if (!byNote.has(hit.file)) byNote.set(hit.file, { path: hit.file, line: '' })
  }
  const hits = [...byNote.values()]
  return { hits: hits.slice(0, limit), more: hits.length > limit }
}

/**
 * The hits of `find` as text (R26): the boards' hits as `hitsToMarkdown` writes them, and then, before
 * its closing lines, the notes on no board under `## Notes on no board`.
 */
function findText(query: string, found: FoundHits, notSearched: readonly string[], loose: { hits: NoteHit[]; more: boolean }): string {
  const text = hitsToMarkdown(query, found, notSearched)
  if (loose.hits.length === 0) return text
  const parts = text.replace(/\n$/, '').split('\n\n').filter((p) => p !== '*(nothing found)*')
  const closing = parts.findIndex((p) => p.startsWith('More than ') || p.startsWith('Not searched, because'))
  const at = closing < 0 ? parts.length : closing
  const lines = loose.hits.map((h) => `- Note \`notes/${h.path}\`${h.line === '' ? '' : `: ${h.line}`}`)
  const section = ['## Notes on no board', [...lines, ...(loose.more ? [`More than ${loose.hits.length} notes found. Add a word to narrow it.`] : [])].join('\n')]
  parts.splice(at, 0, ...section)
  return `${parts.join('\n\n')}\n`
}

/** R24 over the boards of `folder` as read: at most `limit` hits, and the files that could not be read, in file-name order. Note cards are searched by their note's words now (T11). */
function findAmong(folder: string, boards: readonly Board[], query: string, limit: number, { markMissing = false } = {}): FoundHits & { notSearched: string[] } {
  const assets = listNames(path.join(folder, 'assets'))
  const ok = boards.filter((b): b is Extract<Board, { state: 'ok' }> => b.state === 'ok')
  const noteContents = noteContentsOf(folder, ok.map((b) => b.doc))
  // P12: an agent's find names a missing note; the board list's search has no line to show it on.
  const missingNotes = markMissing ? missingNotesOf(ok.map((b) => b.doc), noteContents) : undefined
  const readable = ok.map((b): FindBoard => ({ file: b.file, id: b.id, changed: b.changed, doc: b.doc, imageFiles: imageFilesOf(b.doc, assets), details: detailsIn(folder), noteContents, ...(missingNotes && { missingNotes }) }))
  const notSearched = boards.flatMap((b) => (b.state === 'ok' ? [] : [b.file])).sort(byName)
  return { ...findIn(readable, query, { orderOf: readingOrderOf, limit }), notSearched }
}

/**
 * What the board list's search asks (step 4e, point 1): `find` over the folder as it is now, through
 * the code the command's `find` goes through, with `limit` hits at most. Note cards are found by their
 * note's words now; a note on no board has nowhere to open in the list and is not given. Words that
 * give no term read nothing at all. Writes nothing (R28).
 */
export async function findInFolder(folder: string, query: string, limit: number): Promise<FoundHits & { notSearched: string[] }> {
  if (parseQuery(query).length === 0) return { hits: [], more: false, notSearched: [] }
  return findAmong(folder, await readBoards(folder), query, limit)
}

/** The text of one reading of the folder, or the refusal it ends in. */
async function textOf(given: string, asked: Reading): Promise<string> {
  const folder = checkFolder(given)
  const boards = await readBoards(folder)

  if (asked.command === 'boards') {
    const rows = boards.map((b): BoardRow => (b.state === 'ok' ? { file: b.file, changed: b.changed, state: 'ok', title: b.doc.title, ...countsOf(b.doc) } : b))
    return boardsToMarkdown(rows)
  }

  if (asked.command === 'find') {
    const { notSearched, ...found } = findAmong(folder, boards, asked.query, FIND_LIMIT, { markMissing: true })
    const placed = noteFilesOf(boards.flatMap((b) => (b.state === 'ok' ? [b.doc] : [])))
    const loose = parseQuery(asked.query).length === 0 ? { hits: [], more: false } : findInLooseNotes(folder, placed, asked.query, FIND_LIMIT)
    return findText(asked.query, found, notSearched, loose)
  }

  const board = chosen(boards, asked.board)
  if (asked.command === 'outline') return outlineOf(board.doc, { order: readingOrderOf(board.doc) })
  const assets = listNames(path.join(folder, 'assets'))
  // T11: a note card is read with its note's words as they are on disk now (the reading file keeps one line).
  const noteContents = noteContentsOf(folder, [board.doc])
  const options = { ...optionsOf(board.file, board.doc, assets, folder), noteContents, missingNotes: missingNotesOf([board.doc], noteContents) }
  if (asked.item === undefined) return boardToMarkdown(board.doc, options)
  const part = partOf(board.doc, asked.item, options)
  if (!part.found) throw new Refusal(part.message)
  return part.markdown
}

/** The board a name means (R25), as it is on disk now; refused as `read` refuses one. `rev` is the revision the vault knows it by. Writes nothing. */
export async function chooseBoard(given: string, wanted: string): Promise<{ file: string; id: string; rev: string; changed: number; doc: BoardDoc }> {
  const { file, id, rev, changed, doc } = chosen(await readBoards(checkFolder(given)), wanted)
  return { file, id, rev, changed, doc }
}

/** Every board of the folder that can be read, most recently changed first, the same moment by file name. Writes nothing. */
export async function readableBoards(given: string): Promise<Array<{ file: string; id: string; changed: number; doc: BoardDoc }>> {
  const boards = await readBoards(checkFolder(given))
  return boards
    .flatMap((b) => (b.state === 'ok' ? [{ file: b.file, id: b.id, changed: b.changed, doc: b.doc }] : []))
    .sort((a, b) => b.changed - a.changed || byName(a.file, b.file))
}

/**
 * Reads the folder as it is now and answers one reading: the text the command prints, or the
 * sentence it refuses with. Never throws: anything unexpected is a sentence too.
 */
export async function answer(given: string, asked: Reading): Promise<Answer> {
  try {
    return { ok: true, text: await textOf(given, asked) }
  } catch (e) {
    return { ok: false, sentence: e instanceof Refusal ? e.message : `Yuriful could not read the folder: ${e instanceof Error ? e.message : String(e)}` }
  }
}
