/// <reference types="node" />
/**
 * The `yuriful` command (agent canvas Slice 4, rules R20 to R30 and R40, and "The command" and
 * "Agent tools (step 4d)" under "Fixed for the tests" in docs/agent-canvas-slice-4-plan.md; Slice 6
 * plan, rule L11):
 *
 *   npm run --silent yuriful -- <folder> boards | outline <board> | read <board> [<frame or card>] | find <words…>
 *                                        | live | picture <target> [--board <board>] [--no-labels] [--width <n>] [--out <file>] | mcp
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
 * `mcp` serves the agent tools (`mcp.ts`) on standard input and output until the input ends, then
 * ends with code 0. A folder that is not Yuriful's is refused first, before a word of the protocol.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { PICTURE_WIDTH } from '../src/persistence/vaultApi.ts'
import { liveContext, livePicture } from './liveReading.ts'
import type { PictureAsk } from './liveReading.ts'
import { serve } from './mcp.ts'
import { Refusal, answer, checkFolder } from './readingFolder.ts'
import type { Reading } from './readingFolder.ts'

export const USAGE = [
  'Usage: npm run --silent yuriful -- <folder> <command>',
  '',
  'Reads a Yuriful folder and prints Markdown. It never changes anything in the folder.',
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

const COMMANDS = ['boards', 'outline', 'read', 'find', 'live', 'picture', 'mcp'] as const

type Asked = Reading | { command: 'mcp' } | { command: 'live' } | { command: 'picture'; ask: PictureAsk; out?: string }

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

/** What the words after the folder ask for, checked before the folder is looked at. */
function parse(rest: readonly string[]): Asked {
  const [command, ...args] = rest
  if (!(COMMANDS as readonly string[]).includes(command!)) {
    throw new Refusal(`${command!.startsWith('-') ? `${command} is not an option` : `${command} is not a command`}. The commands are boards, outline, read, find, live, picture and mcp.`)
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

  const result = await answer(given!, asked)
  if (!result.ok) {
    io.err(`${result.sentence}\n`)
    return 1
  }
  io.out(result.text)
  return 0
}
