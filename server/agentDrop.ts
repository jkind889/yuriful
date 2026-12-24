/// <reference types="node" />
/**
 * An update dropped on a board in one call: a note card, then images, then videos, sent as one
 * proposal. The command `drop` and the agent tool `propose_drop` both go through here. Node only.
 *
 * It looks at the board, previews the changes and submits them through `agentProposals.ts`, with the
 * same checks and one-time pass as an agent that makes the three calls itself. Placement is left to
 * Yuriful. Everything that can be refused without a browser is refused before the first preview.
 *
 * The board's id and revision and the bytes of every file are taken once, at the start. What is
 * submitted is what was previewed, on the board that was looked at, with a pass no other call can use.
 */
import fs from 'node:fs'
import path from 'node:path'
import { newId } from '../src/model/id.ts'
import { MAX_NOTE_BYTES } from '../src/model/notes/index.ts'
import { MAX_PROPOSAL_ITEMS, modelName, readDraft } from '../src/model/proposals/index.ts'
import type { DraftChange } from '../src/model/proposals/index.ts'
import { cardBlocks } from '../src/model/proposals/shared.ts'
import { DRIFTED, formatChecks, previewProposal, proposeChanges } from './agentProposals.ts'
import type { Bound, LocalImage, Proposer } from './agentProposals.ts'
import { boundedChunks, errorCode } from './files.ts'
import { imageInfo } from './imageInfo.ts'
import { agentName } from './liveHub.ts'
import { headerAgent } from './liveReading.ts'
import type { LiveAnswer } from './liveReading.ts'
import { findRunningVault } from './local.ts'
import { canonicalImageName } from './previewGate.ts'
import { MAX_PROPOSAL_VIDEOS, proposalVideoHash } from './previewVideos.ts'
import { PROPOSAL_ID, draftContextOf, reasonRefusal } from './proposals.ts'
import { Refusal, checkFolder, chooseBoard } from './readingFolder.ts'
import { videoName } from './videoCapture.ts'
import { VIDEO_VAULT_MAX_BYTES, detectVideoContainer } from './videoMedia.ts'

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

/** Opens a file a drop names, once, and hands over its bytes, at most `maxBytes` of them. Refused by the name it was given. */
async function openGiven<T>(given: string, cwd: string, what: 'an image' | 'a video' | 'a note', maxBytes: number, tooLarge: Refusal, take: (chunks: AsyncIterable<Buffer>, handle: fs.promises.FileHandle) => Promise<T>): Promise<T> {
  if (given.trim() === '') throw new Refusal(`Give the path of ${what}.`)
  let handle: fs.promises.FileHandle | undefined
  try {
    handle = await fs.promises.open(path.resolve(cwd, given), 'r')
    const stat = await handle.stat()
    if (!stat.isFile()) throw new Refusal(`${given} is ${stat.isDirectory() ? 'a folder, ' : ''}not ${what}.`)
    if (stat.size > maxBytes) throw tooLarge
    return await take(boundedChunks(handle, maxBytes, () => tooLarge), handle)
  } catch (e) {
    if (e instanceof Refusal) throw e
    const code = errorCode(e)
    throw new Refusal(code === 'ENOENT' || code === 'ENOTDIR' ? `${given} was not found.` : `${given} could not be read.`)
  } finally {
    await handle?.close()
  }
}

const readBounded = (given: string, cwd: string, what: 'an image' | 'a note', maxBytes: number, tooLarge: Refusal): Promise<Buffer> =>
  openGiven(given, cwd, what, maxBytes, tooLarge, async (chunks) => {
    const parts: Buffer[] = []
    for await (const chunk of chunks) parts.push(chunk)
    return Buffer.concat(parts)
  })

const noteTooLarge = (what: string) => new Refusal(`${what} is larger than the ${MAX_NOTE_BYTES / 1024} KB a note can be.`)

async function noteOf(input: DropInput, cwd: string): Promise<string | undefined> {
  if (input.noteFile === undefined) return input.note
  if (input.note !== undefined) throw new Refusal('Give either --note or --note-file.')
  const file = input.noteFile
  const bytes = await readBounded(file, cwd, 'a note', MAX_NOTE_BYTES, noteTooLarge(file))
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
const distinct = (files: readonly string[], cwd: string) => [...new Map(files.map((file) => [path.resolve(cwd, file), file]))]

/**
 * The images' bytes and the videos' hashes, by the full path the changes name them by. The images are
 * sent from here and never read again. A video stays on disk, so its hash is checked each time it is sent.
 */
async function holdMedia(images: readonly string[], videos: readonly string[], cwd: string): Promise<Required<Pick<Bound, 'images' | 'expectedVideoHashes'>>> {
  const clips = distinct(videos, cwd)
  if (clips.length > MAX_PROPOSAL_VIDEOS) throw new Refusal(`Drop up to ${MAX_PROPOSAL_VIDEOS} videos at a time.`)
  const held = new Map<string, LocalImage>()
  let room = MAX_IMAGE_BYTES
  for (const [file, given] of distinct(images, cwd)) {
    const bytes = await readBounded(given, cwd, 'an image', room, new Refusal('Drop up to 128 MB of images at a time.'))
    room -= bytes.length
    const info = imageInfo(bytes)
    if (!info) throw new Refusal(`${given} is not an image Yuriful can add.`)
    held.set(file, { file, bytes, info })
  }
  const hashes = new Map<string, string>()
  for (const [file, given] of clips) {
    hashes.set(file, await openGiven(given, cwd, 'a video', VIDEO_VAULT_MAX_BYTES, new Refusal(`${given} is larger than the 250 MB a video can be.`), async (chunks, handle) => {
      const head = Buffer.alloc(64)
      const { bytesRead } = await handle.read(head, 0, head.length, 0)
      const type = detectVideoContainer(head.subarray(0, bytesRead))
      if (!type) throw new Refusal('Choose a valid MP4 or WebM video.')
      return proposalVideoHash(chunks, canonicalImageName(videoName(path.basename(file), type), type))
    }))
  }
  return { images: held, expectedVideoHashes: hashes }
}

/** The name the proposal will carry. One typed for this drop is kept whole or refused. A client's own is shortened as every tool does. */
function agentOf(who: Proposer): string {
  const given = who.agent ?? 'Command line'
  if (!who.strictAgent) return given
  const name = given.trim()
  if (agentName(headerAgent(name)) !== name) throw new Refusal('Give the agent’s name in up to 40 plain ASCII characters, with single spaces.')
  return name
}

/** What a drop is told when its look or preview no longer holds. It has no preview step of its own to go back to. */
const OUTDATED: ReadonlySet<string | undefined> = new Set(['look-first', 'no-pass', 'conflict'])
const refused = (answer: LiveAnswer): LiveAnswer =>
  OUTDATED.has(answer.code) ? { ...answer, ok: false, sentence: DRIFTED }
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
  const agent = agentOf(who)
  if (who.run !== undefined && !PROPOSAL_ID.test(who.run)) throw new Refusal('A run is named by up to 128 letters, digits, “_” and “-”.')
  if (input.frame !== undefined && isBlank(input.frame)) throw new Refusal('Give the frame’s name, label code or id.')

  const note = await noteOf(input, cwd)
  if (images.length + videos.length === 0 && input.title === undefined && isBlank(note)) throw new Refusal('Give an image, a video, a title or a note to drop.')
  const changes = dropChanges(input, note)
  if (changes.length > MAX_PROPOSAL_ITEMS) throw new Refusal(`This drop has ${changes.length} items. Send at most ${MAX_PROPOSAL_ITEMS} at a time.`)
  const card = changes[0]?.kind === 'add-text' ? changes[0] : undefined
  if (card?.words && Buffer.byteLength(card.words, 'utf8') > MAX_NOTE_BYTES) throw noteTooLarge('The note')
  const media = await holdMedia(images, videos, cwd)
  // The frame and the words are judged by the rules of a draft, once and before a browser starts.
  const read = readDraft([card ?? { kind: 'add-text', words: 'Drop', ...(input.frame && { place: { in: input.frame } }) }], draftContextOf(folder, board.doc, new Map()))
  if (!read.ok) throw new Refusal(read.refusals[0]!.replace(/^Change 1: /, '').replace(/^\p{Ll}/u, (c) => c.toUpperCase()))

  const drifted = (at: { id?: string; rev?: string } | null) => at?.id !== board.id || at.rev !== board.rev
  // One agent and one run for every call: the pass of a preview is good for its own agent only.
  const caller: Proposer = { agent, run: who.run ?? newId() }
  const model = modelName(input.model)
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    // Another board can have taken the file's name by now, or this one can have been saved.
    if (attempt > 1 && drifted(await chooseBoard(folder, board.file).catch(() => null))) throw new Refusal(DRIFTED)
    const bound: Bound = { ...media, passId: newId() }
    const look = await previewProposal(folder, { board: board.file }, caller)
    if (!look.ok) return refused(look)
    if (drifted({ id: look.boardId, rev: look.rev })) throw new Refusal(DRIFTED)
    const preview = await previewProposal(folder, { board: board.file, changes }, caller, bound)
    if (!preview.ok) return refused(preview)
    if (drifted({ id: preview.boardId, rev: preview.rev })) throw new Refusal(DRIFTED)
    const sent = await proposeChanges(folder, { board: board.file, changes, reason, ...(model !== undefined && { model }) }, caller, false, bound)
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
