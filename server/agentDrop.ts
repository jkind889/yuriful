/// <reference types="node" />
/**
 * An update dropped on a board in one call: a note card, then images, then videos, sent as one
 * proposal. The command `drop` and the agent tool `propose_drop` both go through here. Node only.
 *
 * It looks at the board, previews the changes and submits them through `agentProposals.ts`, with the
 * same checks and one-time pass as an agent that makes the three calls itself. Placement is left to
 * Yuriful. Everything that can be refused without a browser is refused before the first preview.
 */
import fs from 'node:fs'
import path from 'node:path'
import { newId } from '../src/model/id.ts'
import { MAX_NOTE_BYTES } from '../src/model/notes/index.ts'
import { MAX_PROPOSAL_ITEMS, modelName, readDraft } from '../src/model/proposals/index.ts'
import type { DraftChange } from '../src/model/proposals/index.ts'
import { cardBlocks } from '../src/model/proposals/shared.ts'
import { formatChecks, previewProposal, proposeChanges } from './agentProposals.ts'
import type { Proposer } from './agentProposals.ts'
import type { LiveAnswer } from './liveReading.ts'
import { findRunningVault } from './local.ts'
import { MAX_PROPOSAL_VIDEOS } from './previewVideos.ts'
import { PROPOSAL_ID, draftContextOf, reasonRefusal } from './proposals.ts'
import { Refusal, checkFolder, chooseBoard } from './readingFolder.ts'
import { VIDEO_VAULT_MAX_BYTES } from './videoMedia.ts'

export interface DropInput {
  board: string
  frame?: string
  images?: readonly string[]
  videos?: readonly string[]
  title?: string
  /** Markdown for the card. Give this or `noteFile`. */
  note?: string
  noteFile?: string
  reason?: string
  model?: string
  /** What relative file paths start from; the process's own folder when absent. */
  cwd?: string
}

export const DROP_LOCAL_ONLY = 'propose_drop is only available locally on the host computer.'

const MAX_TITLE = 200
const MAX_AGENT = 120
const MAX_IMAGE_BYTES = 128 * 1024 * 1024
/** As many as `propose_capture` makes when other proposals keep arriving. */
const ATTEMPTS = 3

const isBlank = (words: string | undefined) => (words ?? '').trim() === ''

/** The title as the line of Markdown that heads the card. */
function headingOf(title: string): string {
  const line = title.trim()
  if (line === '' || line.length > MAX_TITLE || /[\r\n]/.test(line)) throw new Refusal(`Give the title in one line of up to ${MAX_TITLE} characters.`)
  const heading = `## ${line}`
  const [block, ...rest] = cardBlocks(heading, undefined, [])
  if (rest.length > 0 || block?.type !== 'heading' || block.level !== 2 || !block.content?.length) {
    throw new Refusal('The title can’t be shown as a heading. Leave out HTML, links and images.')
  }
  return heading
}

/** The changes of a drop in the order they are placed. `note` is the card's Markdown, already read from its file. */
export function dropChanges(input: DropInput, note: string | undefined = input.note): DraftChange[] {
  const cwd = input.cwd ?? process.cwd()
  const where = input.frame ? { place: { in: input.frame } } : {}
  const card = [...(input.title === undefined ? [] : [headingOf(input.title)]), ...(isBlank(note) ? [] : [note!])]
  return [
    ...(card.length > 0 ? [{ kind: 'add-text' as const, words: card.join('\n\n'), surface: 'card' as const, ...where }] : []),
    ...(input.images ?? []).map((file) => ({ kind: 'add-image' as const, file: path.resolve(cwd, file), ...where })),
    ...(input.videos ?? []).map((file) => ({ kind: 'add-video' as const, file: path.resolve(cwd, file), ...where })),
  ]
}

/** The size of a file that can be opened; refused by the name it was given. */
async function sizeOf(given: string, cwd: string, what: 'an image' | 'a video' | 'a note'): Promise<number> {
  if (given.trim() === '') throw new Refusal(`Give the path of ${what}.`)
  const full = path.resolve(cwd, given)
  let stat: fs.Stats
  try {
    stat = await fs.promises.stat(full)
    if (stat.isFile()) await (await fs.promises.open(full, 'r')).close()
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    throw new Refusal(code === 'ENOENT' || code === 'ENOTDIR' ? `${given} was not found.` : `${given} could not be read.`)
  }
  if (!stat.isFile()) throw new Refusal(`${given} is ${stat.isDirectory() ? 'a folder, ' : ''}not ${what}.`)
  return stat.size
}

const noteTooLarge = (what: string) => new Refusal(`${what} is larger than the ${MAX_NOTE_BYTES / 1024} KB a note can be.`)

async function noteOf(input: DropInput, cwd: string): Promise<string | undefined> {
  if (input.noteFile === undefined) return input.note
  if (input.note !== undefined) throw new Refusal('Give either --note or --note-file.')
  const file = input.noteFile
  if (await sizeOf(file, cwd, 'a note') > MAX_NOTE_BYTES) throw noteTooLarge(file)
  let bytes: Buffer
  try {
    bytes = await fs.promises.readFile(path.resolve(cwd, file))
  } catch {
    throw new Refusal(`${file} could not be read.`)
  }
  let words: string
  try {
    // Also drops the byte order mark Windows PowerShell writes.
    words = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Refusal(`${file} is not UTF-8 text.`)
  }
  if (isBlank(words)) throw new Refusal(`${file} is empty.`)
  return words
}

/** Each file once, however often it is named. */
const distinct = (files: readonly string[], cwd: string) => [...new Map(files.map((file) => [path.resolve(cwd, file), file])).values()]

async function checkMedia(images: readonly string[], videos: readonly string[], cwd: string): Promise<void> {
  const clips = distinct(videos, cwd)
  if (clips.length > MAX_PROPOSAL_VIDEOS) throw new Refusal(`Drop up to ${MAX_PROPOSAL_VIDEOS} videos at a time.`)
  let total = 0
  for (const file of distinct(images, cwd)) total += await sizeOf(file, cwd, 'an image')
  for (const file of clips) {
    if (await sizeOf(file, cwd, 'a video') > VIDEO_VAULT_MAX_BYTES) throw new Refusal(`${file} is larger than the 250 MB a video can be.`)
  }
  if (total > MAX_IMAGE_BYTES) throw new Refusal('Drop up to 128 MB of images at a time.')
}

/** What a drop is told when its look or preview no longer holds. It has no preview step of its own to go back to. */
const OUTDATED: ReadonlySet<string | undefined> = new Set(['look-first', 'no-pass', 'conflict'])
const refused = (answer: LiveAnswer): LiveAnswer =>
  OUTDATED.has(answer.code) ? { ...answer, ok: false, sentence: 'The board or a file changed while this was being prepared. Drop it again.' }
  : answer.checks ? { ...answer, ok: false, sentence: formatChecks(answer.checks.refusals, answer.checks.warnings, 'Revise the update and drop it again.') }
  : answer

async function drop(given: string, input: DropInput, who: Proposer): Promise<LiveAnswer> {
  const folder = checkFolder(given)
  const board = await chooseBoard(folder, input.board)
  if (!(await findRunningVault(folder))) throw new Refusal('Start Yuriful on this folder to drop an update.')

  const cwd = input.cwd ?? process.cwd()
  const { images = [], videos = [], reason = 'Review this update.' } = input
  const reasonRefused = reasonRefusal(reason)
  if (reasonRefused !== null) throw new Refusal(reasonRefused)
  const agent = who.agent ?? 'Command line'
  if (isBlank(agent) || agent.length > MAX_AGENT) throw new Refusal(`Give the agent’s name in up to ${MAX_AGENT} characters.`)
  if (who.run !== undefined && !PROPOSAL_ID.test(who.run)) throw new Refusal('A run is named by up to 128 letters, digits, “_” and “-”.')
  if (input.frame !== undefined && isBlank(input.frame)) throw new Refusal('Give the frame’s name, label code or id.')

  const note = await noteOf(input, cwd)
  if (images.length + videos.length === 0 && input.title === undefined && isBlank(note)) throw new Refusal('Give an image, a video, a title or a note to drop.')
  const changes = dropChanges(input, note)
  if (changes.length > MAX_PROPOSAL_ITEMS) throw new Refusal(`This drop has ${changes.length} items. Send at most ${MAX_PROPOSAL_ITEMS} at a time.`)
  const card = changes[0]?.kind === 'add-text' ? changes[0] : undefined
  if (card?.words && Buffer.byteLength(card.words, 'utf8') > MAX_NOTE_BYTES) throw noteTooLarge('The note')
  await checkMedia(images, videos, cwd)
  // The frame and the words are judged by the rules of a draft, once and before a browser starts.
  const read = readDraft([card ?? { kind: 'add-text', words: 'Drop', ...(input.frame && { place: { in: input.frame } }) }], draftContextOf(folder, board.doc, new Map()))
  if (!read.ok) throw new Refusal(read.refusals[0]!.replace(/^Change 1: /, '').replace(/^\p{Ll}/u, (c) => c.toUpperCase()))

  // One agent and one run for every call: the pass of a preview is good for its own agent only.
  const caller: Proposer = { agent, run: who.run ?? newId() }
  const model = modelName(input.model)
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const look = await previewProposal(folder, { board: board.file }, caller)
    if (!look.ok) return refused(look)
    const preview = await previewProposal(folder, { board: board.file, changes }, caller)
    if (!preview.ok) return refused(preview)
    const sent = await proposeChanges(folder, { board: board.file, changes, reason, ...(model !== undefined && { model }) }, caller)
    if (sent.ok) {
      const warned = formatChecks([], preview.checks?.warnings, '')
      return warned === '' ? sent : { ...sent, text: `${sent.text}\n${warned}\n` }
    }
    // Another proposal took room after the preview, and nothing was kept. Any other failure may have been.
    if (sent.code !== 'waiting-changed') return refused(sent)
  }
  throw new Refusal('Other proposals kept arriving on this board. Drop it again.')
}

/** The proposal a drop made, or the sentence that refuses it. Never throws. */
export async function proposeDrop(folder: string, input: DropInput, who: Proposer = {}): Promise<LiveAnswer> {
  if (who.remote) return { ok: false, sentence: DROP_LOCAL_ONLY }
  try {
    return await drop(folder, input, who)
  } catch (e) {
    return { ok: false, sentence: e instanceof Refusal ? e.message : `Yuriful could not send this update: ${e instanceof Error ? e.message : String(e)}` }
  }
}
