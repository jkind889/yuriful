/// <reference types="node" />
/**
 * The `yuriful` command (agent canvas Slice 4, rules R20 to R30 and R40, and "The command" and
 * "Agent tools (step 4d)" under "Fixed for the tests" in docs/agent-canvas-slice-4-plan.md; Slice 6
 * plan, rule L11):
 *
 *   npm run --silent yuriful -- <folder> boards | outline <board> | read <board> [<frame or card>] | find <words…>
 *                                        | live | picture <target> [--board <board>] [--no-labels] [--width <n>] [--out <file>]
 *                                        | propose <board> --reason <line> --file <changes.json> | proposals [<board>] [--all]
 *                                        | create-board --file <board.json> | mcp
 *
 * Started by `yuriful.mjs`, which loads this file through Vite as `vault.mjs` loads `command.ts`.
 * Node only.
 *
 * The four readings go through `answer` in `readingFolder.ts`, the code the agent tools use too: it
 * reads the folder's files directly, whether or not Yuriful is running on it, and writes nothing at
 * all (R28). `live` and `picture` go through `liveReading.ts`, as the tools `live_context` and
 * `read_picture` do: they ask the Yuriful running on the folder. `picture` writes the picture to the
 * file `--out` names, or else to a new file in this computer's temporary folder, and prints where.
 * Markdown goes to `out` and ends with code 0. A refusal is one sentence on `err` and code 1.
 *
 * `propose` and `proposals` go through `agentProposals.ts`, as the tools `propose_changes` and
 * `list_proposals` do (Slice 7, A31): `propose` asks the Yuriful running on the folder to keep a
 * proposal, by "Command line", each call a run of its own (A33); `proposals` reads the folder.
 * `create-board` goes through `agentBoards.ts`, as the tool `create_board` does (Slice 9): it asks the
 * Yuriful running on the folder to make a new board, by "Command line", from the title, request and
 * outline its JSON file holds.
 *
 * `mcp` serves the agent tools (`mcp.ts`) on standard input and output until the input ends, then
 * ends with code 0. A folder that is not Yuriful's is refused first, before a word of the protocol.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { PICTURE_WIDTH } from '../src/persistence/vaultApi.ts'
import { createAgentBoard } from './agentBoards.ts'
import { listProposals, proposeChanges } from './agentProposals.ts'
import { liveContext, livePicture } from './liveReading.ts'
import type { PictureAsk } from './liveReading.ts'
import { serve } from './mcp.ts'
import { Refusal, answer, checkFolder } from './readingFolder.ts'
import type { Reading } from './readingFolder.ts'

export const USAGE = [
  'Usage: npm run --silent yuriful -- <folder> <command>',
  '',
  'Reads a Yuriful folder and prints Markdown. Three commands can write. propose asks the',
  'running Yuriful to keep a proposal, which changes no board until the owner accepts it, and create-board asks',
  'it to make a new board. follow-up can edit untouched items on closed agent boards directly.',
  '',
  '  boards                          every board, most recently changed first',
  '  outline <board>                 a board\'s frames and what each holds',
  '  read <board> [<frame or card>]  a board, or one frame or card of it, by its id or a frame\'s name;',
  '                                  a note card shows its note\'s words as they are now',
  '  find <words…>                   every card, caption, frame, image and title that holds all the words, in',
  '                                  any order; a word also matches inside a longer word (“rain” finds “grain”);',
  '                                  the words need not be on one line, and the first line holding one is shown;',
  '                                  put words in double quotes to find them together; notes on no board are',
  '                                  listed after the boards',
  '  live                            what the open Yuriful tab shows: its board, what is selected and what is in view',
  '  picture <target>                a picture of "viewport", "selection", a frame, or ids and label codes separated',
  '                                  by commas, drawn by the open tab; for a frame with no tab open, the saved one',
  '      --board <board>             the board it is of (otherwise the board the open tab shows)',
  '      --no-labels                 without the label codes drawn on it',
  `      --width <n>                 its width in pixels, ${PICTURE_WIDTH.min} to ${PICTURE_WIDTH.max} (${PICTURE_WIDTH.default} otherwise)`,
  '      --out <file>                where to write it (otherwise a new file in the temporary folder)',
  '  propose <board>                 propose changes for the owner to accept or reject; needs Yuriful running',
  '      --reason <line>             one line saying why, at most 200 characters',
  '      --file <changes.json>       a JSON file holding the list of changes, as the propose_changes tool takes them',
  '  follow-up <board>               same options as propose. Applies eligible changes and proposes the rest',
  '  proposals [<board>]             the proposals waiting on a board, or on every board, with each change\'s state',
  '      --all                       decided ones too',
  '  create-board                    make a new board from a Markdown outline; needs Yuriful running',
  '      --file <board.json>         a JSON file holding { "title", "request", "outline" }, as the create_board tool',
  '                                  takes them: the request in one line; in the outline each "## " heading is a',
  '                                  frame, "layout: masonry" (or column, grid, rows) under it sets its layout, a',
  '                                  smaller heading with its words or a list is one card, ![description](image) is',
  '                                  a picture from a file (a full path, or relative to the folder you run this in)',
  '                                  or a public web address, an italic line under it its caption, and',
  '                                  "links to: Name" wires the frame to the frame of that name',
  '  mcp                             the same readings as tools over the Model Context Protocol, for an agent\'s client to start',
  '',
  'A board is named by its file or its title. Put a name that holds spaces in quotes.',
  '',
].join('\n')

export interface Io {
  out: (text: string) => void
  err: (text: string) => void
  /** Where `mcp` reads the protocol from; standard input when not given. */
  input?: Readable
  /** Where `mcp` writes the protocol to; standard output when not given. */
  output?: Writable
}

const COMMANDS = ['boards', 'outline', 'read', 'find', 'live', 'picture', 'propose', 'proposals', 'follow-up', 'create-board', 'mcp'] as const

type Asked =
  | Reading
  | { command: 'mcp' }
  | { command: 'live' }
  | { command: 'picture'; ask: PictureAsk; out?: string }
  | { command: 'propose'; board: string; reason: string; file: string }
  | { command: 'follow-up'; board: string; reason: string; file: string }
  | { command: 'proposals'; board?: string; all: boolean }
  | { command: 'create-board'; file: string }

/** The query of `find`: its words joined with spaces; one that holds a space, and no quote of its own, is put in quotes. */
const queryOf = (words: readonly string[]) => words.map((w) => (/\s/.test(w) && !/["“”]/.test(w) ? `"${w}"` : w)).join(' ')

/** The words after `picture`: its target and options. */
function pictureOf(args: readonly string[]): Asked {
  let target: string | undefined
  let board: string | undefined
  let out: string | undefined
  let labels = true
  let width: number = PICTURE_WIDTH.default
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--no-labels') labels = false
    else if (arg === '--board' || arg === '--width' || arg === '--out') {
      const value = args[++i]
      if (value === undefined || value === '') throw new Refusal(`${arg} needs a value.`)
      if (arg === '--board') board = value
      else if (arg === '--out') out = value
      else {
        width = /^\d{1,5}$/.test(value) ? Number(value) : NaN
        if (!(width >= PICTURE_WIDTH.min && width <= PICTURE_WIDTH.max)) throw new Refusal(`--width needs a number from ${PICTURE_WIDTH.min} to ${PICTURE_WIDTH.max}.`)
      }
    } else if (arg.startsWith('--')) throw new Refusal(`${arg} is not an option of picture.`)
    else if (target === undefined) target = arg
    else throw new Refusal('picture takes one target. Put a name that holds spaces in quotes, and separate ids with commas.')
  }
  if (target === undefined || target.trim() === '') throw new Refusal('picture needs a target: viewport, selection, a frame, or ids and label codes separated by commas.')
  return { command: 'picture', ask: { target, labels, width, ...(board !== undefined && { board }) }, ...(out !== undefined && { out }) }
}

/** The words after `propose`: its board, its reason and the file of its changes. */
function proposeOf(args: readonly string[], command: 'propose' | 'follow-up'): Asked {
  let board: string | undefined
  let reason: string | undefined
  let file: string | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--reason' || arg === '--file') {
      const value = args[++i]
      if (value === undefined) throw new Refusal(`${arg} needs a value.`)
      if (arg === '--reason') reason = value
      else file = value
    } else if (arg.startsWith('--')) throw new Refusal(`${arg} is not an option of ${command}.`)
    else if (board === undefined) board = arg
    else throw new Refusal(`${command} takes one board. Put a name that holds spaces in quotes.`)
  }
  if (board === undefined) throw new Refusal(`${command} needs a board: its file or its title.`)
  if (reason === undefined) throw new Refusal(`${command} needs --reason: one line saying why.`)
  if (file === undefined || file === '') throw new Refusal(`${command} needs --file: a JSON file holding the list of changes.`)
  return { command, board, reason, file }
}

/** The words after `proposals`: a board, or none for every board, and `--all`. */
function proposalsOf(args: readonly string[]): Asked {
  let board: string | undefined
  let all = false
  for (const arg of args) {
    if (arg === '--all') all = true
    else if (arg.startsWith('--')) throw new Refusal(`${arg} is not an option of proposals.`)
    else if (board === undefined) board = arg
    else throw new Refusal('proposals takes at most one board. Put a name that holds spaces in quotes.')
  }
  return { command: 'proposals', ...(board !== undefined && { board }), all }
}

/** The words after `create-board`: the file of the new board. */
function createBoardOf(args: readonly string[]): Asked {
  let file: string | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--file') {
      const value = args[++i]
      if (value === undefined) throw new Refusal(`${arg} needs a value.`)
      file = value
    } else if (arg.startsWith('--')) throw new Refusal(`${arg} is not an option of create-board.`)
    else throw new Refusal('create-board takes nothing but --file: a JSON file holding the title, the request and the outline.')
  }
  if (file === undefined || file === '') throw new Refusal('create-board needs --file: a JSON file holding the title, the request and the outline.')
  return { command: 'create-board', file }
}

/** The JSON in a file a command names; refused when it cannot be read or is not JSON. */
function jsonIn(file: string, holds: string): unknown {
  let text: string
  try {
    text = fs.readFileSync(path.resolve(file), 'utf8')
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    throw new Refusal(code === 'ENOENT' || code === 'ENOTDIR' ? `${file} was not found.` : `${file} could not be read.`)
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new Refusal(`${file} is not JSON. It holds ${holds}.`)
  }
}

/** The title, request and outline in the file `create-board` names; refused unless it is a JSON object holding the three as strings. */
function boardIn(file: string): { title: string; request: string; outline: string } {
  const board = jsonIn(file, 'the title, the request and the outline, as the create_board tool takes them')
  const shape = 'Write them as a JSON object: { "title": …, "request": …, "outline": … }.'
  if (typeof board !== 'object' || board === null || Array.isArray(board)) throw new Refusal(`${file} does not hold a board. ${shape}`)
  const given = board as Record<string, unknown>
  for (const key of ['title', 'request', 'outline'] as const) {
    if (typeof given[key] !== 'string') throw new Refusal(`${file} needs "${key}" as a string. ${shape}`)
  }
  return { title: given.title as string, request: given.request as string, outline: given.outline as string }
}

/** The list of changes in the file `propose` names; refused when it cannot be read or is not a JSON list. */
function changesIn(file: string): unknown[] {
  const changes = jsonIn(file, 'the list of changes, as the propose_changes tool takes them')
  if (!Array.isArray(changes)) throw new Refusal(`${file} does not hold a list of changes. Write them as a JSON list: [ { "kind": … }, … ].`)
  return changes
}

/** What the words after the folder ask for, checked before the folder is looked at. */
function parse(rest: readonly string[]): Asked {
  const [command, ...args] = rest
  if (!(COMMANDS as readonly string[]).includes(command!)) {
    throw new Refusal(`${command!.startsWith('-') ? `${command} is not an option` : `${command} is not a command`}. The commands are boards, outline, read, find, live, picture, propose, proposals, follow-up, create-board and mcp.`)
  }
  const c = command as (typeof COMMANDS)[number]
  if ((c === 'boards' || c === 'mcp' || c === 'live') && args.length > 0) throw new Refusal(`${c} takes nothing after it.`)
  if ((c === 'outline' || c === 'read') && args.length === 0) throw new Refusal(`${c} needs a board: its file or its title.`)
  if (c === 'outline' && args.length > 1) throw new Refusal('outline takes one board. Put a name that holds spaces in quotes.')
  if (c === 'read' && args.length > 2) throw new Refusal('read takes a board and at most one frame or card. Put a name that holds spaces in quotes.')
  if (c === 'find' && args.join('').trim() === '') throw new Refusal('find needs the words to look for.')
  switch (c) {
    case 'boards':
    case 'mcp':
    case 'live':
      return { command: c }
    case 'picture':
      return pictureOf(args)
    case 'propose':
    case 'follow-up':
      return proposeOf(args, c)
    case 'proposals':
      return proposalsOf(args)
    case 'create-board':
      return createBoardOf(args)
    case 'outline':
      return { command: c, board: args[0]! }
    case 'read':
      return args.length === 1 ? { command: c, board: args[0]! } : { command: c, board: args[0]!, item: args[1]! }
    case 'find':
      return { command: c, query: queryOf(args) }
  }
}

/** Writes the picture where `--out` says, or to a new file in the temporary folder; gives the line that says where. */
function writePicture(image: { data: string; mimeType: string }, out: string | undefined): string {
  const file = path.resolve(out ?? path.join(os.tmpdir(), `yuriful-picture-${Date.now()}.${image.mimeType === 'image/png' ? 'png' : 'webp'}`))
  fs.writeFileSync(file, Buffer.from(image.data, 'base64'))
  return `Written to ${file}\n`
}

/**
 * Runs the command on the words after `--`. Hands what it prints to `out` and `err` and gives the
 * code to end with; for `mcp`, once its input has ended.
 */
export async function run(argv: readonly string[], io: Io): Promise<number> {
  if (argv.length <= 1 || argv.includes('--help') || argv.includes('-h')) {
    io.out(USAGE)
    return 0
  }
  const [given, ...rest] = argv
  let asked: Asked
  let folder = given!
  try {
    if (given!.startsWith('-')) throw new Refusal(`${given} is not an option. Give the folder first.`)
    asked = parse(rest)
    // The agent tools are given the folder once, as a full path, and refuse here before a word of the protocol.
    if (asked.command === 'mcp') folder = checkFolder(given!)
  } catch (e) {
    if (!(e instanceof Refusal)) throw e
    io.err(`${e.message}\n`)
    return 1
  }

  if (asked.command === 'mcp') {
    try {
      await serve(folder, { input: io.input ?? process.stdin, output: io.output ?? process.stdout, err: io.err })
      return 0
    } catch (e) {
      io.err(`Yuriful's agent tools stopped: ${e instanceof Error ? e.message : String(e)}\n`)
      return 1
    }
  }

  if (asked.command === 'live' || asked.command === 'picture') {
    const result = asked.command === 'live' ? await liveContext(given!) : await livePicture(given!, asked.ask)
    if (!result.ok) {
      io.err(`${result.sentence}\n`)
      return 1
    }
    let where = ''
    if (result.image) {
      try {
        where = writePicture(result.image, asked.command === 'picture' ? asked.out : undefined)
      } catch (e) {
        io.err(`The picture could not be written: ${e instanceof Error ? e.message : String(e)}\n`)
        return 1
      }
    }
    io.out(`${result.text}${where === '' ? '' : `\n${where}`}`)
    return 0
  }

  if (asked.command === 'propose' || asked.command === 'follow-up' || asked.command === 'proposals' || asked.command === 'create-board') {
    let result
    try {
      result = asked.command === 'proposals'
        ? await listProposals(given!, { ...(asked.board !== undefined && { board: asked.board }), state: asked.all ? 'all' : 'pending' })
        : asked.command === 'create-board'
          ? await createAgentBoard(given!, boardIn(asked.file), { agent: 'Command line' })
          : await proposeChanges(given!, { board: asked.board, reason: asked.reason, changes: changesIn(asked.file) }, { agent: 'Command line' }, asked.command === 'follow-up')
    } catch (e) {
      if (!(e instanceof Refusal)) throw e
      result = { ok: false as const, sentence: e.message }
    }
    if (!result.ok) {
      io.err(`${result.sentence}\n`)
      return 1
    }
    io.out(result.text)
    return 0
  }

  const result = await answer(given!, asked)
  if (!result.ok) {
    io.err(`${result.sentence}\n`)
    return 1
  }
  io.out(result.text)
  return 0
}
