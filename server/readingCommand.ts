/// <reference types="node" />
/**
 * The `yuriful` command (agent canvas Slice 4, rules R20 to R30, and "The command" under "Fixed for
 * the tests" in docs/agent-canvas-slice-4-plan.md):
 *
 *   npm run yuriful -- <folder> boards | outline <board> | read <board> [<frame or card>] | find <words…>
 *
 * Started by `yuriful.mjs`, which loads this file through Vite as `vault.mjs` loads `command.ts`.
 * Node only.
 *
 * It reads the folder's files directly, whether or not Yuriful is running on it, and writes nothing
 * at all (R28): no board, no history, no mark, nothing under `.yuriful/`, no temporary file. It
 * never opens the folder as a vault (`Vault.open` makes folders and takes the device's name); it
 * lists `boards/` and `assets/` and reads each board file once, as it is on disk now (R30).
 *
 * Markdown goes to `out` and ends with code 0. A refusal is one sentence on `err` and code 1.
 */
import fs from 'node:fs'
import path from 'node:path'
import { readBoardFile } from '../src/model/boardFile.ts'
import { createEmptyDoc, referencedAssetIds } from '../src/model/doc.ts'
import { boardToMarkdown } from '../src/model/reading/boardToMarkdown.ts'
import { findIn, hitsToMarkdown } from '../src/model/reading/find.ts'
import type { FindBoard } from '../src/model/reading/find.ts'
import { readingOrderOf } from '../src/model/reading/order.ts'
import { boardsToMarkdown, countsOf, outlineOf, partOf, whichBoard } from '../src/model/reading/readingViews.ts'
import type { BoardRow } from '../src/model/reading/readingViews.ts'
import type { BoardDoc } from '../src/model/types.ts'
import { findImageFiles } from '../src/model/vaultNames.ts'
import { listNames, readWaiting } from './files.ts'

export const USAGE = [
  'Usage: npm run yuriful -- <folder> <command>',
  '',
  'Reads a Yuriful folder and prints Markdown. It never changes anything in the folder.',
  '',
  '  boards                          every board, most recently changed first',
  '  outline <board>                 a board\'s frames and what each holds',
  '  read <board> [<frame or card>]  a board, or one frame or card of it, by its id or a frame\'s name',
  '  find <words…>                   every card, caption, frame, image and title that holds all the words',
  '  mcp                             agent tools over the Model Context Protocol (not in this build yet)',
  '',
  'A board is named by its file or its title. Put a name that holds spaces in quotes.',
  '',
].join('\n')

export interface Io {
  out: (text: string) => void
  err: (text: string) => void
}

const BOARD_EXT = '.board.jsonl'
/** How long a board file another program holds is waited for (the vault's own wait, rule 24 of Slice 2). */
const HELD_WAIT_MS = 2000
const COMMANDS = ['boards', 'outline', 'read', 'find'] as const

class Refusal extends Error {}

/** One board file as it is on disk now. */
type Board =
  | { file: string; changed: number; state: 'ok'; id: string; doc: BoardDoc }
  | { file: string; changed: number; state: 'newer' | 'unreadable' }

/** R29: a folder with a `boards` or `.yuriful` folder in it, looked at without touching anything. */
function checkFolder(given: string): string {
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
    if (read.ok) boards.push({ file, changed, state: 'ok', id: read.meta.id, doc: { ...createEmptyDoc(), ...read.board } })
    else boards.push({ file, changed, state: read.reason })
  }
  return boards
}

/** An image's asset id to its file in `assets/`, as the vault matches them. */
const imageFilesOf = (doc: BoardDoc, assets: readonly string[]) => findImageFiles(referencedAssetIds(doc.objects), assets)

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

/** The query of `find`: its words joined with spaces; one that holds a space, and no quote of its own, is put in quotes. */
const queryOf = (words: readonly string[]) => words.map((w) => (/\s/.test(w) && !/["“”]/.test(w) ? `"${w}"` : w)).join(' ')

/** What the words after the folder ask for, checked before the folder is looked at. */
function parse(rest: readonly string[]): { command: (typeof COMMANDS)[number]; args: readonly string[] } {
  const [command, ...args] = rest
  if (command === 'mcp') throw new Refusal('The agent tools (mcp) are not in this build of Yuriful yet.')
  if (!(COMMANDS as readonly string[]).includes(command!)) {
    throw new Refusal(`${command!.startsWith('-') ? `${command} is not an option` : `${command} is not a command`}. The commands are boards, outline, read and find.`)
  }
  const c = command as (typeof COMMANDS)[number]
  if (c === 'boards' && args.length > 0) throw new Refusal('boards takes nothing after it.')
  if ((c === 'outline' || c === 'read') && args.length === 0) throw new Refusal(`${c} needs a board: its file or its title.`)
  if (c === 'outline' && args.length > 1) throw new Refusal('outline takes one board. Put a name that holds spaces in quotes.')
  if (c === 'read' && args.length > 2) throw new Refusal('read takes a board and at most one frame or card. Put a name that holds spaces in quotes.')
  if (c === 'find' && args.join('').trim() === '') throw new Refusal('find needs the words to look for.')
  return { command: c, args }
}

/**
 * Runs the command on the words after `--`. Hands what it prints to `out` and `err` and gives the
 * code to end with.
 */
export async function run(argv: readonly string[], io: Io): Promise<number> {
  if (argv.length <= 1 || argv.includes('--help') || argv.includes('-h')) {
    io.out(USAGE)
    return 0
  }
  try {
    const [given, ...rest] = argv
    if (given!.startsWith('-')) throw new Refusal(`${given} is not an option. Give the folder first.`)
    const { command, args } = parse(rest)
    const folder = checkFolder(given!)
    const boards = await readBoards(folder)

    if (command === 'boards') {
      const rows = boards.map((b): BoardRow => (b.state === 'ok' ? { file: b.file, changed: b.changed, state: 'ok', title: b.doc.title, ...countsOf(b.doc) } : b))
      io.out(boardsToMarkdown(rows))
      return 0
    }

    if (command === 'find') {
      const assets = listNames(path.join(folder, 'assets'))
      const readable = boards.flatMap((b): FindBoard[] => (b.state === 'ok' ? [{ file: b.file, id: b.id, changed: b.changed, doc: b.doc, imageFiles: imageFilesOf(b.doc, assets) }] : []))
      const q = queryOf(args)
      const notSearched = boards.flatMap((b) => (b.state === 'ok' ? [] : [b.file]))
      io.out(hitsToMarkdown(q, findIn(readable, q, { orderOf: readingOrderOf }), notSearched))
      return 0
    }

    const board = chosen(boards, args[0]!)
    const order = readingOrderOf(board.doc)
    if (command === 'outline') {
      io.out(outlineOf(board.doc, { order }))
      return 0
    }
    const options = { file: board.file, imageFiles: imageFilesOf(board.doc, listNames(path.join(folder, 'assets'))), order }
    if (args.length === 1) {
      io.out(boardToMarkdown(board.doc, options))
      return 0
    }
    const part = partOf(board.doc, args[1]!, options)
    if (!part.found) throw new Refusal(part.message)
    io.out(part.markdown)
    return 0
  } catch (e) {
    io.err(`${e instanceof Refusal ? e.message : `Yuriful could not read the folder: ${e instanceof Error ? e.message : String(e)}`}\n`)
    return 1
  }
}
