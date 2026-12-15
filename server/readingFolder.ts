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
 * lists `boards/` and `assets/` and reads each board file once, as it is on disk now (R30). Nothing
 * is kept from one answer to the next.
 */
import fs from 'node:fs'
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
import { findImageFiles } from '../src/model/vaultNames.ts'
import { listNames, readWaiting } from './files.ts'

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
  | { file: string; changed: number; state: 'ok'; id: string; doc: BoardDoc }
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
    const read = readBoardFile(bytes.toString('utf8'))
    if (read.ok) boards.push({ file, changed, state: 'ok', id: read.meta.id, doc: docOf(read.board) })
    else boards.push({ file, changed, state: read.reason })
  }
  return boards
}

/** An image's asset id to its file in `assets/`, as the vault matches them. */
const imageFilesOf = (doc: BoardDoc, assets: readonly string[]) => findImageFiles(referencedAssetIds(doc.objects), assets)

/** A board as a board file holds it, as the document the reading functions take. */
export const docOf = (board: BoardState): BoardDoc => ({ ...createEmptyDoc(), ...board })

/** What the reading form of one board is made from (R8 to R19): its file's name, its images as found among the names in `assets/`, and the order. */
const optionsOf = (file: string, doc: BoardDoc, assets: readonly string[]) => ({ file, imageFiles: imageFilesOf(doc, assets), order: readingOrderOf(doc) })

/**
 * What a board gives (R8 to R19): the reading form of the board `doc` held in the board file `file`,
 * `assets` being the names in `assets/`. The one copy of it: `read <board>` prints it, and the vault
 * writes it as the board's reading file (R31, `readingFile.ts`), so the two cannot drift apart.
 */
export function markdownOf(file: string, doc: BoardDoc, assets: readonly string[]): string {
  return boardToMarkdown(doc, optionsOf(file, doc, assets))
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

/** R24 over the boards of `folder` as read: at most `limit` hits, and the files that could not be read, in file-name order. */
function findAmong(folder: string, boards: readonly Board[], query: string, limit: number): FoundHits & { notSearched: string[] } {
  const assets = listNames(path.join(folder, 'assets'))
  const readable = boards.flatMap((b): FindBoard[] => (b.state === 'ok' ? [{ file: b.file, id: b.id, changed: b.changed, doc: b.doc, imageFiles: imageFilesOf(b.doc, assets) }] : []))
  const notSearched = boards.flatMap((b) => (b.state === 'ok' ? [] : [b.file])).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  return { ...findIn(readable, query, { orderOf: readingOrderOf, limit }), notSearched }
}

/**
 * What the board list's search asks (step 4e, point 1): `find` over the folder as it is now, through
 * the code the command's `find` goes through, with `limit` hits at most. Words that give no term read
 * nothing at all. Writes nothing (R28).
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
    const { notSearched, ...found } = findAmong(folder, boards, asked.query, FIND_LIMIT)
    return hitsToMarkdown(asked.query, found, notSearched)
  }

  const board = chosen(boards, asked.board)
  if (asked.command === 'outline') return outlineOf(board.doc, { order: readingOrderOf(board.doc) })
  const assets = listNames(path.join(folder, 'assets'))
  if (asked.item === undefined) return markdownOf(board.file, board.doc, assets)
  const part = partOf(board.doc, asked.item, optionsOf(board.file, board.doc, assets))
  if (!part.found) throw new Refusal(part.message)
  return part.markdown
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
