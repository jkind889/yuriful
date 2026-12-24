/// <reference types="node" />
/**
 * The `yuriful` command (agent canvas Slice 4, rules R20 to R30 and R40, and "The command" and
 * "Agent tools (step 4d)" under "Fixed for the tests" in docs/agent-canvas-slice-4-plan.md; Slice 6
 * plan, rule L11):
 *
 *   npm run --silent yuriful -- <folder> boards | outline <board> | read <board> [<frame or item>] | find <words…>
 *                                        | live | picture <target> [--board <board>] [--no-labels] [--width <n>] [--out <file>]
 *                                        | propose <board> --reason <line> --file <changes.json> | proposals [<board>] [--all]
 *                                        | drop <board> [--frame <frame>] [--image <file>...] [--video <file>...]
 *                                               [--note <text> | --note-file <file>] [--title <heading>] [--reason <line>]
 *                                               [--agent <name>] [--model <model>] [--run <id>]
 *                                        | create-board --file <board.json>
 *                                        | rename-board <board> --title <title>
 *                                        | requests [<board>] | claim <board> <id> | answer <board> <id> --file <answer.json>
 *                                        | ask <board> --file <question.json> | replies [<board>]
 *                                        | undescribed | claim-images [<limit>] | describe-image <asset> --file <answer.json>
 *                                        | similar <board> <item>
 *                                        | stash | capture --text <words> | --url <address> | --image <file>
 *                                        | sort-stash <id> <group> | propose-capture <id> <board> [--frame <frame>] [--reason <line>]
 *                                        | mcp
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
 * `drop` goes through `agentDrop.ts`, as the tool `propose_drop` does: it previews and proposes files and
 * a note in one call. It is made to be run from another project, so its folder can come from
 * YURIFUL_VAULT, and its paths start from the caller's folder (`Io.cwd`).
 * `create-board` goes through `agentBoards.ts`, as the tool `create_board` does (Slice 9): it asks the
 * Yuriful running on the folder to make a new board, by "Command line", from the title, request and
 * outline its JSON file holds.
 * `requests`, `claim`, `answer`, `ask` and `replies` go through `agentRequests.ts`, as the tools
 * `list_requests`, `claim_request`, `answer_request`, `ask_question` and `list_replies` do (Slice 10,
 * rules 73 to 75): they ask the Yuriful running on the folder, by "Command line", and change no saved board.
 * `undescribed`, `claim-images`, `describe-image` and `similar` go through `agentImages.ts`, as the tools
 * `list_undescribed`, `claim_images`, `describe_image` and `find_similar` do (Slice 11, rule 76): they ask
 * the Yuriful running on the folder, by "Command line".
 * `stash`, `capture`, `sort-stash` and `propose-capture` go through `agentInbox.ts`, as the tools
 * `list_stash`, `capture`, `sort_stash` and `propose_capture` do (Slice 12, rules 77 to 78): they ask the
 * Yuriful running on the folder, by "Command line".
 *
 * `mcp` serves the agent tools (`mcp.ts`) on standard input and output until the input ends, then
 * ends with code 0. A folder that is not Yuriful's is refused first, before a word of the protocol.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { PICTURE_WIDTH } from '../src/persistence/vaultApi.ts'
import { createAgentBoard, renameAgentBoard } from './agentBoards.ts'
import { proposeDrop } from './agentDrop.ts'
import type { DropInput } from './agentDrop.ts'
import { listProposals, proposeChanges } from './agentProposals.ts'
import { pinPictures } from './pinPictures.ts'
import { agentImages } from './agentImages.ts'
import { agentInbox, type InboxInput } from './agentInbox.ts'
import { agentRequest } from './agentRequests.ts'
import { IMAGE_CLAIM } from './readingTools.ts'
import { liveContext, livePicture } from './liveReading.ts'
import type { PictureAsk } from './liveReading.ts'
import { serve } from './mcp.ts'
import { Refusal, answer, checkFolder } from './readingFolder.ts'
import type { Reading } from './readingFolder.ts'

export const USAGE = [
  'Usage: npm run --silent yuriful -- <folder> <command>',
  '',
  'Reads a Yuriful folder and prints Markdown. Some commands can write. On agent-created boards with',
  'Allow direct edits enabled, propose and follow-up apply eligible changes directly. Otherwise only',
  'follow-up can add items and edit untouched items directly on closed agent-created boards.',
  'claim, answer and ask keep their words beside the board.',
  'claim-images and describe-image keep claims and agent descriptions with the images. capture, sort-stash',
  'and propose-capture work on Stash. The owner decides what goes on a board.',
  '',
  '  boards                          every board, most recently changed first',
  '  outline <board>                 a board\'s frames and what each holds',
  '  read <board> [<frame or item>]  a board, or one frame or item of it, by its id or a frame\'s name;',
  '                                  notes show the current words from their Markdown files',
  '  find <words…>                   every item, caption, frame and title that holds all the words, in',
  '                                  any order; a word also matches inside a longer word (“rain” finds “grain”);',
  '                                  the words need not be on one line, and the first line holding one is shown;',
  '                                  put words in double quotes to find them together; notes on no board are',
  '                                  listed after the boards',
  '  live                            what the open Yuriful tab shows: its board, what is selected and what is in view',
  '  picture <target>                a picture of "viewport", "selection", "board", a frame, or ids and label codes',
  '                                  separated by commas (drawn by the open tab, or by Yuriful’s hidden browser',
  '                                  when no tab is open; offline, a frame’s saved preview)',
  '      --board <board>             the board it is of (otherwise the board the open tab shows)',
  '      --no-labels                 without the label codes drawn on it',
  `      --width <n>                 its width in pixels, ${PICTURE_WIDTH.min} to ${PICTURE_WIDTH.max} (${PICTURE_WIDTH.default} otherwise)`,
  '      --out <file>                where to write it (otherwise a new file in the temporary folder)',
  '  propose <board>                 propose changes or apply them with Allow direct edits. Needs Yuriful running',
  '      --reason <line>             one line saying why, at most 200 characters',
  '      --file <changes.json>       a JSON file holding the list of changes, as the propose_changes tool takes them',
  '  follow-up <board>               same options as propose. Applies eligible changes and proposes the rest',
  '  drop <board>                    preview and propose images, videos and a note in one go. Needs Yuriful running',
  '      --image <file…>             images to add, in order. Paths start from the folder you run this in',
  '      --video <file…>             MP4 or WebM videos to add, after the images',
  '      --note <text>               Markdown for a note card placed first, or --note-file <file>',
  '      --title <heading>           a heading for that card',
  '      --frame <frame>             the frame to add to: its name, label code or id',
  '      --reason <line>             what to look at, at most 200 characters',
  '      --agent, --model, --run     the name, model and run id shown with the proposal',
  '                                  Set YURIFUL_VAULT to your folder to start with drop and leave out <folder>',
  '  proposals [<board>]             the proposals waiting on a board, or on every board, with each change\'s state',
  '      --all                       decided ones too',
  '  rename-board <board> --title <title>  rename a board and its file. Up to 120 characters. Needs Yuriful running',
  '  create-board                    make a new board from a Markdown outline; needs Yuriful running',
  '      --file <board.json>         a JSON file holding title, request, outline and optional style, as create_board',
  '                                  takes them: the request in one line; in the outline each "## " heading is a',
  '                                  frame, "layout: masonry" (or column, grid, rows) under it sets its layout, a',
  '                                  smaller heading with its words or a list is one text box, ![description](image) is',
  '                                  a picture from a file (a full path, or relative to the folder you run this in)',
  '                                  or a public web address, an italic line under it its caption, and',
  '                                  "links to: Name" wires the frame to the frame of that name',
  '  requests [<board>]              agent requests from the owner on a board, or on every board,',
  '                                  with which agent has claimed each; needs Yuriful running, as all five below',
  '  claim <board> <id>              claim a request, so the owner and other agents see you have it',
  '  answer <board> <id>             answer a request; the words show under it, and the board stays unchanged',
  '      --file <answer.json>        a JSON object with "words" and an optional "proposal" id',
  '                                  for three arrangements, give "words" and "arrangements" with three ids',
  '  ask <board>                     ask the owner about frames or items without changing the board',
  '      --file <question.json>      a JSON file holding { "items", "words", "choices" }: items lists ids or',
  '                                  label codes, and choices the answers the owner can choose from',
  '  replies [<board>]               the owner\'s answers to the questions you asked, on a board or on every board',
  '  undescribed                     whether the owner asks for image descriptions, and how many images are free to',
  '                                  claim; this and the next three commands need Yuriful running',
  `  claim-images [<limit>]          claim images to describe for 15 minutes, ${IMAGE_CLAIM.default} unless told, at most ${IMAGE_CLAIM.max}; each with`,
  '                                  its board and item, its asset and the path of its file to open in an image viewer',
  '  describe-image <asset>          give the description of an image you claimed',
  '      --file <answer.json>        a JSON file holding { "description" }',
  '  similar <board> <item>          the pictures on any board that look like that picture, closest first',
  '  stash                           list captures waiting in Stash with their ids, groups, sources and times',
  '                                  needs Yuriful running, as all three below',
  '  capture                         save one item to Stash',
  '      --text <words>              a few words',
  '      --url <address>             a web page (http or https), kept as its preview picture and title',
  '      --image <file>              a picture file on this computer, at most 32 MB',
  '  sort-stash <id> <group>         group a capture in Stash. Use "" to remove it from its group',
  '  propose-capture <id> <board>    suggest placing a capture on a board for the owner to approve',
  '      --frame <frame>             the frame to place it in: its name, label code or id',
  '      --reason <line>             one line saying why, at most 200 characters',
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
  /** What the relative paths of `drop` start from; the process's own folder when not given. */
  cwd?: string
}

const COMMANDS = ['boards', 'outline', 'read', 'find', 'live', 'picture', 'propose', 'proposals', 'follow-up', 'drop', 'create-board', 'rename-board', 'requests', 'claim', 'answer', 'ask', 'replies', 'undescribed', 'claim-images', 'describe-image', 'similar', 'stash', 'capture', 'sort-stash', 'propose-capture', 'mcp'] as const

type Asked =
  | Reading
  | { command: 'mcp' }
  | { command: 'live' }
  | { command: 'picture'; ask: PictureAsk; out?: string }
  | { command: 'propose'; board: string; reason: string; file: string }
  | { command: 'follow-up'; board: string; reason: string; file: string }
  | { command: 'proposals'; board?: string; all: boolean }
  | { command: 'drop'; input: DropInput; agent?: string; run?: string }
  | { command: 'create-board'; file: string }
  | { command: 'rename-board'; board: string; title: string }
  | RequestAsked
  | ImageAsked
  | StashAsked

/** What a stash command asks for; these go through `agentInbox.ts`. */
type StashAsked = { command: 'stash' | 'capture' | 'sort-stash' | 'propose-capture'; input: InboxInput }

const isStash = (asked: Asked): asked is StashAsked => ['stash', 'capture', 'sort-stash', 'propose-capture'].includes(asked.command)

/** What an image command asks for; these go through `agentImages.ts`. */
type ImageAsked =
  | { command: 'undescribed' }
  | { command: 'claim-images'; limit?: number }
  | { command: 'describe-image'; asset: string; file: string }
  | { command: 'similar'; board: string; item: string }

const isImage = (asked: Asked): asked is ImageAsked => ['undescribed', 'claim-images', 'describe-image', 'similar'].includes(asked.command)

/** What a request command asks for; these go through `agentRequests.ts`. */
type RequestAsked =
  | { command: 'requests' | 'replies'; board?: string }
  | { command: 'claim'; board: string; id: string }
  | { command: 'answer'; board: string; id: string; file: string }
  | { command: 'ask'; board: string; file: string }

const isRequest = (asked: Asked): asked is RequestAsked => ['requests', 'claim', 'answer', 'ask', 'replies'].includes(asked.command)

const DROP_ONCE = ['--frame', '--note', '--note-file', '--title', '--reason', '--agent', '--model', '--run']
const DROP_FILES = ['--image', '--video']

/** The options of each command that take the word after them as their value. */
const VALUED = new Map<string, readonly string[]>([
  ['picture', ['--board', '--width', '--out']],
  ['propose', ['--reason', '--file']],
  ['follow-up', ['--reason', '--file']],
  ['drop', [...DROP_ONCE, ...DROP_FILES]],
  ['create-board', ['--file']],
  ['rename-board', ['--title']],
  ['answer', ['--file']],
  ['ask', ['--file']],
  ['describe-image', ['--file']],
  ['capture', ['--text', '--url', '--image']],
  ['propose-capture', ['--frame', '--reason']],
])

/** Whether `drop` stands first, with the folder left out. A command in second place always has the folder before it, also a folder named “drop”. */
const leavesOutFolder = (argv: readonly string[]) => argv[0] === 'drop' && !(COMMANDS as readonly string[]).includes(argv[1]!)

/** Whether the words ask for the usage. `--help` and `-h` do anywhere but right after an option that takes a value. */
function asksForHelp(argv: readonly string[]): boolean {
  const at = leavesOutFolder(argv) ? 0 : 1
  const valued = VALUED.get(argv[at] ?? '') ?? []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--help' || arg === '-h') return true
    if (i > at && valued.includes(arg)) i++
  }
  return false
}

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

/** The words after `drop`: its board and options. `--image` and `--video` take every file up to the next option, and can be given again. */
function dropOf(args: readonly string[]): Asked {
  let board: string | undefined
  const once = new Map<string, string>()
  const files: Record<string, string[]> = { '--image': [], '--video': [] }
  const isOption = (arg: string) => DROP_ONCE.includes(arg) || DROP_FILES.includes(arg)
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (DROP_ONCE.includes(arg)) {
      const value = args[++i]
      // Only a note may be blank: beside images it is no note. `agentDrop.ts` refuses one with nothing else.
      if (value === undefined || isOption(value) || (value.trim() === '' && arg !== '--note')) throw new Refusal(`${arg} needs a value.`)
      if (once.has(arg)) throw new Refusal(`drop takes ${arg} once.`)
      once.set(arg, value)
    } else if (DROP_FILES.includes(arg)) {
      const from = i + 1
      while (i + 1 < args.length && !args[i + 1]!.startsWith('--')) files[arg]!.push(args[++i]!)
      if (i + 1 === from || args.slice(from, i + 1).some((file) => file.trim() === '')) throw new Refusal(`${arg} needs a value.`)
    } else if (arg.startsWith('--')) throw new Refusal(`${arg} is not an option of drop.`)
    else if (board === undefined) board = arg
    else throw new Refusal('drop takes one board. Put a name that holds spaces in quotes.')
  }
  if (board === undefined || board.trim() === '') throw new Refusal('drop needs a board right after it: its file or its title.')
  if (once.has('--note') && once.has('--note-file')) throw new Refusal('Give either --note or --note-file.')
  const given = (key: string, option: string) => (once.has(option) ? { [key]: once.get(option)! } : {})
  return {
    command: 'drop',
    input: {
      board, images: files['--image']!, videos: files['--video']!,
      ...given('frame', '--frame'), ...given('title', '--title'), ...given('note', '--note'), ...given('noteFile', '--note-file'), ...given('reason', '--reason'), ...given('model', '--model'),
    },
    ...given('agent', '--agent'), ...given('run', '--run'),
  }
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

/**
 * The words after a request command: its board and id, as many as it takes, and `--file` for `answer` and `ask`.
 * `requests` and `replies` take at most a board.
 */
function requestOf(command: RequestAsked['command'], args: readonly string[]): RequestAsked {
  const takesFile = command === 'answer' || command === 'ask'
  const holds = command === 'answer' ? 'the words of the answer' : 'the items, the words and the choices of the question'
  const names: string[] = []
  let file: string | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--file' && takesFile) {
      const value = args[++i]
      if (value === undefined) throw new Refusal(`${arg} needs a value.`)
      file = value
    } else if (arg.startsWith('--')) throw new Refusal(`${arg} is not an option of ${command}.`)
    else names.push(arg)
  }
  if (command === 'requests' || command === 'replies') {
    if (names.length > 1) throw new Refusal(`${command} takes at most one board. Put a name that holds spaces in quotes.`)
    return { command, ...(names[0] !== undefined && { board: names[0] }) }
  }
  const wantsId = command !== 'ask'
  if (names.length === 0) throw new Refusal(`${command} needs a board: its file or its title.`)
  if (wantsId && names.length === 1) throw new Refusal(`${command} needs the request’s id, as requests gives it.`)
  if (names.length > (wantsId ? 2 : 1)) {
    throw new Refusal(`${command} takes ${wantsId ? 'a board and a request’s id' : 'one board'}. Put a name that holds spaces in quotes.`)
  }
  if (takesFile && (file === undefined || file === '')) throw new Refusal(`${command} needs --file: a JSON file holding ${holds}.`)
  if (command === 'claim') return { command, board: names[0]!, id: names[1]! }
  if (command === 'answer') return { command, board: names[0]!, id: names[1]!, file: file! }
  return { command, board: names[0]!, file: file! }
}

/** The words after an image command: a limit for `claim-images`, an asset and `--file` for `describe-image`, a board and item for `similar`. */
function imageOf(command: ImageAsked['command'], args: readonly string[]): ImageAsked {
  const names: string[] = []
  let file: string | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--file' && command === 'describe-image') {
      const value = args[++i]
      if (value === undefined) throw new Refusal(`${arg} needs a value.`)
      file = value
    } else if (arg.startsWith('--')) throw new Refusal(`${arg} is not an option of ${command}.`)
    else names.push(arg)
  }
  switch (command) {
    case 'undescribed':
      if (names.length > 0) throw new Refusal('undescribed takes nothing after it.')
      return { command }
    case 'claim-images': {
      if (names.length > 1) throw new Refusal('claim-images takes at most one number.')
      if (names.length === 0) return { command }
      const limit = /^\d{1,2}$/.test(names[0]!) ? Number(names[0]) : NaN
      if (!(limit >= 1 && limit <= IMAGE_CLAIM.max)) throw new Refusal(`claim-images takes a number from 1 to ${IMAGE_CLAIM.max}.`)
      return { command, limit }
    }
    case 'describe-image':
      if (names.length === 0) throw new Refusal('describe-image needs the image’s asset, as claim-images gives it.')
      if (names.length > 1) throw new Refusal('describe-image takes one asset.')
      if (file === undefined || file === '') throw new Refusal('describe-image needs --file: a JSON file holding the description.')
      return { command, asset: names[0]!, file }
    case 'similar':
      if (names.length === 0) throw new Refusal('similar needs a board: its file or its title.')
      if (names.length === 1) throw new Refusal('similar needs a picture of the board: its id or label code.')
      if (names.length > 2) throw new Refusal('similar takes a board and one picture. Put a name that holds spaces in quotes.')
      return { command, board: names[0]!, item: names[1]! }
  }
}

/**
 * The words after a stash command: nothing for `stash`; exactly one of `--text`, `--url` and `--image`
 * for `capture`; an id and a group (which may be "") for `sort-stash`; an id, a board and optionally
 * `--frame` and `--reason` for `propose-capture`.
 */
function stashOf(command: StashAsked['command'], args: readonly string[]): StashAsked {
  const options = VALUED.get(command) ?? []
  const names: string[] = []
  const given = new Map<string, string>()
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (options.includes(arg)) {
      const value = args[++i]
      if (value === undefined) throw new Refusal(`${arg} needs a value.`)
      if (given.has(arg)) throw new Refusal(`${command} takes ${arg} once.`)
      given.set(arg, value)
    } else if (arg.startsWith('--')) throw new Refusal(`${arg} is not an option of ${command}.`)
    else names.push(arg)
  }
  switch (command) {
    case 'stash':
      if (names.length > 0) throw new Refusal('stash takes nothing after it.')
      return { command, input: { action: 'list' } }
    case 'capture': {
      if (names.length > 0 || given.size !== 1) throw new Refusal('capture takes exactly one of --text <words>, --url <address> or --image <file>.')
      const [[option, value]] = [...given] as [[string, string]]
      if (value.trim() === '') throw new Refusal(`${option} needs a value.`)
      const input: InboxInput = option === '--text' ? { action: 'capture', text: value } : option === '--url' ? { action: 'capture', url: value } : { action: 'capture', image: value }
      return { command, input }
    }
    case 'sort-stash':
      if (names.length === 0 || names[0]!.trim() === '') throw new Refusal('sort-stash needs an item id from the stash command.')
      if (names.length === 1) throw new Refusal('Give sort-stash a group name or "" to remove the item from its group.')
      if (names.length > 2) throw new Refusal('sort-stash takes an id and one group. Put a name that holds spaces in quotes.')
      return { command, input: { action: 'sort', id: names[0]!, group: names[1]! } }
    case 'propose-capture': {
      if (names.length === 0 || names[0]!.trim() === '') throw new Refusal('propose-capture needs an item id from the stash command.')
      if (names.length === 1 || names[1]!.trim() === '') throw new Refusal('propose-capture needs a board: its file or its title.')
      if (names.length > 2) throw new Refusal('propose-capture takes an id and one board. Put a name that holds spaces in quotes.')
      for (const option of ['--frame', '--reason']) if (given.get(option)?.trim() === '') throw new Refusal(`${option} needs a value.`)
      const frame = given.get('--frame')
      const reason = given.get('--reason')
      return { command, input: { action: 'propose', id: names[0]!, board: names[1]!, ...(frame !== undefined && { frame }), ...(reason !== undefined && { reason }) } }
    }
  }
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
function boardIn(file: string): { title: string; request: string; outline: string; style?: unknown } {
  const board = jsonIn(file, 'the title, the request and the outline, as the create_board tool takes them')
  const shape = 'Write them as a JSON object: { "title": …, "request": …, "outline": … }.'
  if (typeof board !== 'object' || board === null || Array.isArray(board)) throw new Refusal(`${file} does not hold a board. ${shape}`)
  const given = board as Record<string, unknown>
  for (const key of ['title', 'request', 'outline'] as const) {
    if (typeof given[key] !== 'string') throw new Refusal(`${file} needs "${key}" as a string. ${shape}`)
  }
  return { title: given.title as string, request: given.request as string, outline: given.outline as string, style: given.style }
}

/** A JSON object in a file a request command names, or the refusal that says what it should hold. */
function objectIn(file: string, holds: string, shape: string): Record<string, unknown> {
  const given = jsonIn(file, holds)
  if (typeof given !== 'object' || given === null || Array.isArray(given)) throw new Refusal(`${file} does not hold ${holds}. ${shape}`)
  return given as Record<string, unknown>
}

/** The words of the answer, and the proposal it links to, in the file `answer` names, as the answer_request tool takes them. */
function answerIn(file: string): { words: string; proposal?: string; arrangements?: string[] } {
  const shape = 'Give a JSON object with "words". To link changes, add "proposal" with one id or "arrangements" with three ids.'
  const given = objectIn(file, 'the words of an answer', shape)
  if (typeof given.words !== 'string') throw new Refusal(`${file} needs "words" as a string. ${shape}`)
  if (given.proposal !== undefined && typeof given.proposal !== 'string') throw new Refusal(`${file} needs "proposal" as a string, or none. ${shape}`)
  const list = given.arrangements
  if (list !== undefined && (!Array.isArray(list) || !list.every(id => typeof id === 'string'))) throw new Refusal(`${file} needs "arrangements" as a list of proposal ids, or none. ${shape}`)
  if (list !== undefined && given.proposal !== undefined) throw new Refusal(`Choose either "proposal" or "arrangements" in ${file}. ${shape}`)
  return { words: given.words, ...(given.proposal !== undefined && { proposal: given.proposal as string }), ...(list !== undefined && { arrangements: list as string[] }) }
}

/** The items, words and choices in the file `ask` names, as the ask_question tool takes them. */
function questionIn(file: string): { items: string[]; words: string; choices: string[] } {
  const shape = 'Write it as a JSON object: { "items": [ids or label codes], "words": …, "choices": [answers] }.'
  const given = objectIn(file, 'a question', shape)
  const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string')
  if (!strings(given.items)) throw new Refusal(`${file} needs "items" as a list of strings. ${shape}`)
  if (typeof given.words !== 'string') throw new Refusal(`${file} needs "words" as a string. ${shape}`)
  if (!strings(given.choices)) throw new Refusal(`${file} needs "choices" as a list of strings. ${shape}`)
  return { items: given.items, words: given.words, choices: given.choices }
}

/** What a request command asks `agentRequests.ts` for; the files it names are read here. */
function requestInput(asked: RequestAsked): Parameters<typeof agentRequest>[1] {
  switch (asked.command) {
    case 'requests':
      return { action: 'list', ...(asked.board !== undefined && { board: asked.board }) }
    case 'replies':
      return { action: 'replies', ...(asked.board !== undefined && { board: asked.board }) }
    case 'claim':
      return { action: 'claim', board: asked.board, id: asked.id }
    case 'answer':
      return { action: 'answer', board: asked.board, id: asked.id, ...answerIn(asked.file) }
    case 'ask':
      return { action: 'ask', board: asked.board, ...questionIn(asked.file) }
  }
}

/** The description in the file `describe-image` names, as the describe_image tool takes it. */
function descriptionIn(file: string): string {
  const shape = 'Write it as a JSON object: { "description": … }.'
  const given = objectIn(file, 'the description of an image', shape)
  if (typeof given.description !== 'string') throw new Refusal(`${file} needs "description" as a string. ${shape}`)
  return given.description
}

/** What an image command asks `agentImages.ts` for; the file it names is read here. */
function imageInput(asked: ImageAsked): Parameters<typeof agentImages>[1] {
  switch (asked.command) {
    case 'undescribed':
      return { action: 'list' }
    case 'claim-images':
      return { action: 'claim', ...(asked.limit !== undefined && { limit: asked.limit }) }
    case 'describe-image':
      return { action: 'describe', asset: asked.asset, description: descriptionIn(asked.file) }
    case 'similar':
      return { action: 'similar', board: asked.board, item: asked.item }
  }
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
    throw new Refusal(`${command!.startsWith('-') ? `${command} is not an option` : `${command} is not a command`}. The commands are boards, outline, read, find, live, picture, propose, proposals, follow-up, drop, create-board, rename-board, requests, claim, answer, ask, replies, undescribed, claim-images, describe-image, similar, stash, capture, sort-stash, propose-capture and mcp.`)
  }
  const c = command as (typeof COMMANDS)[number]
  if ((c === 'boards' || c === 'mcp' || c === 'live') && args.length > 0) throw new Refusal(`${c} takes nothing after it.`)
  if ((c === 'outline' || c === 'read') && args.length === 0) throw new Refusal(`${c} needs a board: its file or its title.`)
  if (c === 'outline' && args.length > 1) throw new Refusal('outline takes one board. Put a name that holds spaces in quotes.')
  if (c === 'read' && args.length > 2) throw new Refusal('read takes a board and at most one frame or item. Put a name that holds spaces in quotes.')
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
    case 'drop':
      return dropOf(args)
    case 'create-board':
      return createBoardOf(args)
    case 'rename-board': {
      const [board, flag, title] = args
      if (!board || board.startsWith('--')) throw new Refusal('rename-board needs a board: its file or its title.')
      if (flag !== '--title' || title === undefined || args.length !== 3) throw new Refusal('Use rename-board <board> --title <title>. Put names with spaces in quotes.')
      return { command: c, board, title }
    }
    case 'requests':
    case 'replies':
    case 'claim':
    case 'answer':
    case 'ask':
      return requestOf(c, args)
    case 'undescribed':
    case 'claim-images':
    case 'describe-image':
    case 'similar':
      return imageOf(c, args)
    case 'stash':
    case 'capture':
    case 'sort-stash':
    case 'propose-capture':
      return stashOf(c, args)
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
  if (argv.length <= 1 || asksForHelp(argv)) {
    io.out(USAGE)
    return 0
  }
  let given = argv[0]!
  let rest = argv.slice(1)
  const cwd = io.cwd ?? process.cwd()
  let asked: Asked
  let folder = given!
  try {
    if (leavesOutFolder(argv)) {
      given = process.env.YURIFUL_VAULT?.trim() ?? ''
      if (given === '') throw new Refusal('Set YURIFUL_VAULT or give the folder before drop.')
      rest = [...argv]
    } else if (given.startsWith('-')) throw new Refusal(`${given} is not an option. Give the folder first.`)
    asked = parse(rest)
    if (asked.command === 'drop') folder = path.resolve(cwd, given!)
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

  if (asked.command === 'propose' || asked.command === 'follow-up' || asked.command === 'proposals' || asked.command === 'drop' || asked.command === 'create-board' || asked.command === 'rename-board' || isRequest(asked) || isImage(asked) || isStash(asked)) {
    let result
    try {
      result = isStash(asked)
        ? await agentInbox(given!, asked.input, { agent: 'Command line' })
        : isImage(asked)
        ? await agentImages(given!, imageInput(asked), { agent: 'Command line' })
        : isRequest(asked)
        ? await agentRequest(given!, requestInput(asked), { agent: 'Command line' })
        : asked.command === 'drop'
        ? await proposeDrop(folder, { ...asked.input, cwd }, { agent: asked.agent ?? 'Command line', strictAgent: asked.agent !== undefined, ...(asked.run !== undefined && { run: asked.run }) })
        : asked.command === 'proposals'
        ? await listProposals(given!, { ...(asked.board !== undefined && { board: asked.board }), state: asked.all ? 'all' : 'pending' })
        : asked.command === 'rename-board'
        ? await renameAgentBoard(given!, asked, { agent: 'Command line' })
        : asked.command === 'create-board'
          ? await createAgentBoard(given!, boardIn(asked.file), { agent: 'Command line' })
          : await proposeChanges(given!, { board: asked.board, reason: asked.reason, changes: changesIn(asked.file) }, { agent: 'Command line' }, asked.command === 'follow-up')
    } catch (e) {
      if (!(e instanceof Refusal)) throw e
      result = { ok: false as const, sentence: e.message }
    }
    if (!result.ok) {
      io.err(`${result.sentence}\n`)
      if (asked.command === 'drop' && result.stills) {
        try {
          const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuriful-drop-'))
          for (const [i, still] of result.stills.entries()) io.err(`${still.label}: ${writePicture(still, path.join(dir, `${i + 1}.png`))}`)
        } catch {
          io.err('Could not write the preview to the temporary folder.\n')
        }
      }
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
  if (asked.command === 'read' && asked.item) {
    const pins = await pinPictures(given!, asked.board, asked.item)
    if (pins.length) {
      try {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuriful-pins-'))
        pins.forEach((pin, i) => io.out('Annotation ' + (i + 1) + ' ' + writePicture(pin, path.join(dir, (i + 1) + '.png'))))
      } catch {
        io.err('Could not write the annotated regions to the temporary folder.\n')
        return 1
      }
    }
  }
  return 0
}
