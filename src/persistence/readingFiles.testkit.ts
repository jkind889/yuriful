/// <reference types="node" />
/**
 * Shared test kit for Slice 4 step 4c ("the file beside each board, and the guide file",
 * docs/agent-canvas-slice-4-plan.md, rules R31 to R39 and points 1 to 10 under
 * "Settled before the tests of 4c were written").
 *
 * Reuses `readingFolder.ts` (`answer`), `readingCommand.testkit.ts` (`snapshotFolderWithMtimes`),
 * `manyBoards.testkit.ts` (`setFileMtime`), `vaultRules.testkit.ts`, `opsRules.testkit.ts`, and
 * `testing/otherBoards.ts` (`isOtherBoardFile`).
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect } from 'vitest'
import { snapshotFolderWithMtimes } from '../../server/readingCommand.testkit.ts'
import { answer } from '../../server/readingFolder.ts'
import type { BoardState } from '../model/ops.ts'
import { makeBoard, makeCompactText, makeFrame, makeImage } from '../model/opsRules.testkit.ts'
import { setFileMtime } from './manyBoards.testkit.ts'
import { isOtherBoardFile } from './testing/otherBoards.ts'
import { listDirEntries } from './vaultRules.testkit.ts'

export const BOARD_EXT = '.board.jsonl'
export const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf])

/** Deterministic timestamp far in the past (whole seconds for cross-filesystem fidelity). */
export const PAST_MTIME_MS = Date.UTC(2020, 0, 2, 3, 4, 5)

/** Converts `<name>.board.jsonl` to `<name>.md`. */
export function readingFileName(boardFile: string): string {
  if (!boardFile.endsWith(BOARD_EXT)) {
    throw new Error(`Expected a .board.jsonl file name, got "${boardFile}"`)
  }
  return `${boardFile.slice(0, -BOARD_EXT.length)}.md`
}

/** Full path to `boards/<name>.md` for `boards/<name>.board.jsonl`. */
export function readingFilePath(folder: string, boardFile: string): string {
  return path.join(folder, 'boards', readingFileName(boardFile))
}

/** R8 opening line for `boardFile`. */
export function yurifulOpeningLine(boardFile: string): string {
  return `<!-- Written by Yuriful from "${boardFile}". Changes made to this file are not read. -->`
}

/** Whether `fileName` is the reading file of one of the two other boards of the recording. */
export function isOtherReadingFile(fileName: string): boolean {
  return fileName.endsWith('.md') && isOtherBoardFile(`${fileName.slice(0, -3)}${BOARD_EXT}`)
}

/** Lists every `.md` entry directly inside `boards/`, excluding the two other boards' reading files. */
export function listOwnMdFiles(folder: string): string[] {
  return listDirEntries(path.join(folder, 'boards')).filter((name) => name.endsWith('.md') && !isOtherReadingFile(name))
}

/** Lists any stray `.yuriful-tmp-*` files in `boards/`. */
export function listStrayTempFiles(folder: string): string[] {
  return listDirEntries(path.join(folder, 'boards')).filter((name) => name.startsWith('.yuriful-tmp-'))
}

/** Sets `filePath`'s modification time far in the past and returns the stat mtime read back. */
export function setPastMtime(filePath: string, mtimeMs = PAST_MTIME_MS): number {
  setFileMtime(filePath, mtimeMs)
  return fs.statSync(filePath).mtimeMs
}

/**
 * The text `answer(folder, { command: 'read', board: boardFile })` gives for `folder` right now
 * (the rule's definition of "what the board gives").
 */
export async function expectedReading(folder: string, boardFile: string): Promise<string> {
  const res = await answer(folder, { command: 'read', board: boardFile })
  if (!res.ok) {
    throw new Error(`answer(read, ${boardFile}) refused: ${res.sentence}`)
  }
  return res.text
}

/**
 * Asserts that `boards/<name>.md` exists as a regular file whose raw bytes equal the UTF-8 text
 * returned by `answer(folder, { command: 'read', board: boardFile })`, with no BOM and LF only.
 */
export async function expectReadingMatchesCommand(
  folder: string,
  boardFile: string,
  ctx = boardFile,
): Promise<string> {
  const expected = await expectedReading(folder, boardFile)
  const mdPath = readingFilePath(folder, boardFile)
  expect(fs.existsSync(mdPath), `${ctx}: reading file "${readingFileName(boardFile)}" must exist`).toBe(true)
  expect(fs.statSync(mdPath).isFile(), `${ctx}: "${readingFileName(boardFile)}" must be a regular file`).toBe(true)
  const raw = fs.readFileSync(mdPath)
  expect(raw.subarray(0, 3).equals(UTF8_BOM), `${ctx}: reading file must have no UTF-8 BOM`).toBe(false)
  expect(raw.toString('utf8'), `${ctx}: reading file text must equal answer(read)`).toBe(expected)
  expect(raw.equals(Buffer.from(expected, 'utf8')), `${ctx}: reading file bytes must equal UTF-8 answer(read)`).toBe(true)
  return expected
}

/**
 * Builds a board whose cards stand in one vertical column, well apart vertically, so reading order
 * is unambiguous regardless of the future order rules (step 4a-2).
 */
export function makeColumnBoard(
  title: string,
  notes: readonly string[],
  opts?: {
    frameName?: string
    frameId?: string
    assetIds?: readonly string[]
    noteIdPrefix?: string
  },
): BoardState {
  const frameId = opts?.frameName !== undefined ? (opts.frameId ?? 'fr-col-1') : undefined
  const assetIds = opts?.assetIds ?? []
  const totalCards = assetIds.length + notes.length
  const frames =
    frameId !== undefined && opts?.frameName !== undefined
      ? [
          makeFrame(frameId, {
            name: opts.frameName,
            left: 20,
            top: 20,
            width: 360,
            height: Math.max(320, totalCards * 320 + 80),
          }),
        ]
      : []

  const idPrefix = opts?.noteIdPrefix ?? 'txt-col'
  const objects = [
    ...assetIds.map((assetId, i) =>
      makeImage(`img-col-${i + 1}`, {
        assetId,
        left: 40,
        top: 40 + i * 320,
        ...(frameId !== undefined && { frameId }),
      }),
    ),
    ...notes.map((text, i) =>
      makeCompactText(`${idPrefix}-${i + 1}`, {
        text,
        left: 40,
        top: 40 + (assetIds.length + i) * 320,
        width: 240,
        ...(frameId !== undefined && { frameId }),
      }),
    ),
  ]
  return makeBoard({ title, frames, objects })
}

/**
 * Pre-event states of `boards/<name>.md`:
 * - a: not there
 * - b: Yuriful's and exactly right
 * - c: Yuriful's and stale
 * - d: Yuriful's but edited by hand (extra words after the first line)
 * - e: not Yuriful's (a person's own notes with other first words)
 * - f: an empty file
 * - g: a folder of that name
 * - h: Yuriful's text behind a UTF-8 byte-order mark
 */
export type ReadingFileState = 'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g' | 'h'

export interface PreparedReadingState {
  mdPath: string
  snapshotBefore: string
  mtimeBefore: number | null
}

/**
 * Places `boards/<name>.md` into one of the eight filesystem states (a through h) before an event,
 * sets its modification time far in the past (by default), and returns its exact snapshot.
 */
export async function prepareReadingFileState(
  folder: string,
  boardFile: string,
  state: ReadingFileState,
  opts?: {
    rightText?: string
    pastMtime?: boolean
    /** For state `h`: if true, places BOM in front of the current right text; otherwise in front of stale Yuriful text. */
    bomWithRightText?: boolean
  },
): Promise<PreparedReadingState> {
  const mdPath = readingFilePath(folder, boardFile)
  const usePastMtime = opts?.pastMtime ?? true
  fs.mkdirSync(path.dirname(mdPath), { recursive: true })
  fs.rmSync(mdPath, { recursive: true, force: true })

  switch (state) {
    case 'a':
      break
    case 'b': {
      const text = opts?.rightText ?? (await expectedReading(folder, boardFile))
      fs.writeFileSync(mdPath, text, 'utf8')
      if (usePastMtime) setPastMtime(mdPath)
      break
    }
    case 'c': {
      const stale = `${yurifulOpeningLine(boardFile)}\n\n# Stale board\n\nOld stale text.\n^stale-1\n`
      fs.writeFileSync(mdPath, stale, 'utf8')
      if (usePastMtime) setPastMtime(mdPath)
      break
    }
    case 'd': {
      const base = opts?.rightText ?? (await expectedReading(folder, boardFile))
      fs.writeFileSync(mdPath, `${base}\nHand-edited extra paragraph.\n`, 'utf8')
      if (usePastMtime) setPastMtime(mdPath)
      break
    }
    case 'e': {
      fs.writeFileSync(mdPath, '# My own notes\n\nWritten by a person, never by Yuriful.\n', 'utf8')
      if (usePastMtime) setPastMtime(mdPath)
      break
    }
    case 'f': {
      fs.writeFileSync(mdPath, '', 'utf8')
      if (usePastMtime) setPastMtime(mdPath)
      break
    }
    case 'g': {
      fs.mkdirSync(mdPath, { recursive: true })
      const inner = path.join(mdPath, 'keep.txt')
      fs.writeFileSync(inner, 'inside user folder\n', 'utf8')
      if (usePastMtime) {
        setPastMtime(inner)
        setPastMtime(mdPath)
      }
      break
    }
    case 'h': {
      const body = opts?.bomWithRightText
        ? (opts.rightText ?? (await expectedReading(folder, boardFile)))
        : `${yurifulOpeningLine(boardFile)}\n\n# Stale behind BOM\n\nOld text behind a byte-order mark.\n^bom-1\n`
      fs.writeFileSync(mdPath, Buffer.concat([UTF8_BOM, Buffer.from(body, 'utf8')]))
      if (usePastMtime) setPastMtime(mdPath)
      break
    }
  }

  const snapshotBefore = snapshotFolderWithMtimes(mdPath)
  const mtimeBefore = fs.existsSync(mdPath) ? fs.statSync(mdPath).mtimeMs : null
  return { mdPath, snapshotBefore, mtimeBefore }
}

/**
 * Point 1 (as corrected after the review of 4c): a person's own copy of a reading file, kept in
 * `boards/` as `copyName` (for example `Archive copy.md`) with a line of their own added at the end.
 * Its first line is Yuriful's line for `fromBoardFile`, not for its own name. The copy is of the
 * reading file of `fromBoardFile` as it is on disk, or of `sourceText` when given (before a start,
 * when Yuriful has written nothing yet). Its time is set far in the past; returns its snapshot.
 */
export function keepCopyByHand(
  folder: string,
  fromBoardFile: string,
  copyName: string,
  opts?: { sourceText?: string; ownLine?: string },
): PreparedReadingState {
  const source = opts?.sourceText ?? fs.readFileSync(readingFilePath(folder, fromBoardFile), 'utf8')
  expect(source.split('\n')[0], 'the copy begins with the source board’s own R8 line').toBe(yurifulOpeningLine(fromBoardFile))
  const mdPath = path.join(folder, 'boards', copyName)
  fs.writeFileSync(mdPath, `${source}\n${opts?.ownLine ?? 'My own note, written into the copy by hand.'}\n`, 'utf8')
  setPastMtime(mdPath)
  return { mdPath, snapshotBefore: snapshotFolderWithMtimes(mdPath), mtimeBefore: fs.statSync(mdPath).mtimeMs }
}

/**
 * Point 1: the `.md` entries in `boards/` whose first line is exactly R8 for `boardFile` (a
 * byte-order mark in front skipped; the line ending in LF, CRLF, or the end of the file), in name order.
 */
export function mdFilesNaming(folder: string, boardFile: string): string[] {
  const line = yurifulOpeningLine(boardFile)
  return listDirEntries(path.join(folder, 'boards')).filter((name) => {
    const full = path.join(folder, 'boards', name)
    if (!name.endsWith('.md') || !fs.statSync(full).isFile()) return false
    let bytes = fs.readFileSync(full)
    if (bytes.subarray(0, 3).equals(UTF8_BOM)) bytes = bytes.subarray(3)
    const text = bytes.toString('utf8')
    if (!text.startsWith(line)) return false
    const rest = text.slice(line.length)
    return rest === '' || rest.startsWith('\n') || rest.startsWith('\r\n')
  })
}

/** Writes `text` as `boards/<name>` with its time far in the past; returns its snapshot. */
export function placeMdByHand(folder: string, name: string, text: string | Buffer): PreparedReadingState {
  const mdPath = path.join(folder, 'boards', name)
  fs.mkdirSync(path.dirname(mdPath), { recursive: true })
  fs.writeFileSync(mdPath, text)
  setPastMtime(mdPath)
  return { mdPath, snapshotBefore: snapshotFolderWithMtimes(mdPath), mtimeBefore: fs.statSync(mdPath).mtimeMs }
}

/**
 * Walks `root` and returns sorted POSIX relative paths of every file or directory whose basename
 * equals `targetBaseLower` (case-insensitively).
 */
export function findEntriesNamed(root: string, targetBaseLower: string): string[] {
  if (!fs.existsSync(root)) return []
  const found: string[] = []
  const visit = (dir: string, rel: string) => {
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.name.toLowerCase() === targetBaseLower) found.push(childRel)
      if (entry.isDirectory()) visit(path.join(dir, entry.name), childRel)
    }
  }
  visit(root, '')
  return found
}

// ---- Stand-in for refusing creating/writing ONE named file (follows vaultRules.testkit.ts) -----

const pathText = (p: fs.PathLike): string =>
  typeof p === 'string' ? p : p instanceof URL ? fileURLToPath(p) : p.toString()

const WRITE_OPEN_FLAGS =
  fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_APPEND

function isWriteOpenFlags(flags: fs.OpenMode | undefined): boolean {
  if (flags === undefined) return false
  if (typeof flags === 'number') return (flags & WRITE_OPEN_FLAGS) !== 0
  return flags.includes('w') || flags.includes('a') || flags.includes('+')
}

function makeFakeFsErrno(code: string, syscall: string, targetPath: string, dest?: string): NodeJS.ErrnoException {
  const detail = dest === undefined ? `'${targetPath}'` : `'${targetPath}' -> '${dest}'`
  return Object.assign(new Error(`${code}: ${syscall} refused, ${syscall} ${detail}`), {
    code,
    syscall,
    path: targetPath,
    ...(dest !== undefined && { dest }),
  })
}

interface SingleFileRefusal {
  target: string
  code: string
}

const singleFileRefusals: SingleFileRefusal[] = []

interface PatchedSingleFileFns {
  openSync: typeof fs.openSync
  writeFileSync: typeof fs.writeFileSync
  appendFileSync: typeof fs.appendFileSync
  renameSync: typeof fs.renameSync
  linkSync: typeof fs.linkSync
  copyFileSync: typeof fs.copyFileSync
}

let fnsBeforeSingleFileRefusal: PatchedSingleFileFns | null = null

function refusedCodeForTargetFile(filePath: fs.PathLike): string | null {
  const resolved = path.resolve(pathText(filePath))
  for (let i = singleFileRefusals.length - 1; i >= 0; i--) {
    if (singleFileRefusals[i]!.target === resolved) return singleFileRefusals[i]!.code
  }
  return null
}

/**
 * Stand-in for a folder that refuses creating or replacing ONE named file (e.g. `AGENTS.md`),
 * whether written directly (`openSync`/`writeFileSync`/`appendFileSync`) or moved/linked/copied
 * from a temporary file (`renameSync`/`linkSync`/`copyFileSync`), while every other file and
 * directory in the same folder succeeds normally. Always release in a `finally`.
 */
export function fakeRefusingFileWrite(filePath: string, code = 'EACCES'): () => Promise<void> {
  const target = path.resolve(filePath)
  if (singleFileRefusals.length === 0) {
    const real: PatchedSingleFileFns = {
      openSync: fs.openSync,
      writeFileSync: fs.writeFileSync,
      appendFileSync: fs.appendFileSync,
      renameSync: fs.renameSync,
      linkSync: fs.linkSync,
      copyFileSync: fs.copyFileSync,
    }
    fnsBeforeSingleFileRefusal = real

    fs.openSync = function openSyncRefusingNamedFile(
      p: fs.PathLike,
      flags?: fs.OpenMode,
      mode?: fs.Mode | null,
    ): number {
      if (isWriteOpenFlags(flags)) {
        const refused = refusedCodeForTargetFile(p)
        if (refused !== null) throw makeFakeFsErrno(refused, 'open', pathText(p))
      }
      return real.openSync(p, flags ?? 'r', mode)
    }

    fs.writeFileSync = function writeFileSyncRefusingNamedFile(
      file: fs.PathOrFileDescriptor,
      data: string | NodeJS.ArrayBufferView,
      options?: fs.WriteFileOptions,
    ): void {
      if (typeof file !== 'number') {
        const refused = refusedCodeForTargetFile(file)
        if (refused !== null) throw makeFakeFsErrno(refused, 'open', pathText(file))
      }
      return real.writeFileSync(file, data, options)
    }

    fs.appendFileSync = function appendFileSyncRefusingNamedFile(
      file: fs.PathOrFileDescriptor,
      data: string | Uint8Array,
      options?: fs.WriteFileOptions,
    ): void {
      if (typeof file !== 'number') {
        const refused = refusedCodeForTargetFile(file)
        if (refused !== null) throw makeFakeFsErrno(refused, 'open', pathText(file))
      }
      return real.appendFileSync(file, data, options)
    }

    fs.renameSync = function renameSyncRefusingNamedFile(oldPath: fs.PathLike, newPath: fs.PathLike): void {
      const refused = refusedCodeForTargetFile(newPath)
      if (refused !== null) throw makeFakeFsErrno(refused, 'rename', pathText(oldPath), pathText(newPath))
      return real.renameSync(oldPath, newPath)
    }

    fs.linkSync = function linkSyncRefusingNamedFile(existingPath: fs.PathLike, newPath: fs.PathLike): void {
      const refused = refusedCodeForTargetFile(newPath)
      if (refused !== null) throw makeFakeFsErrno(refused, 'link', pathText(existingPath), pathText(newPath))
      return real.linkSync(existingPath, newPath)
    }

    fs.copyFileSync = function copyFileSyncRefusingNamedFile(
      src: fs.PathLike,
      dest: fs.PathLike,
      mode?: number,
    ): void {
      const refused = refusedCodeForTargetFile(dest)
      if (refused !== null) throw makeFakeFsErrno(refused, 'copyfile', pathText(src), pathText(dest))
      return real.copyFileSync(src, dest, mode)
    }
  }

  const entry: SingleFileRefusal = { target, code }
  singleFileRefusals.push(entry)
  let released = false
  return async () => {
    if (released) return
    released = true
    const idx = singleFileRefusals.indexOf(entry)
    if (idx >= 0) singleFileRefusals.splice(idx, 1)
    if (singleFileRefusals.length === 0 && fnsBeforeSingleFileRefusal) {
      fs.openSync = fnsBeforeSingleFileRefusal.openSync
      fs.writeFileSync = fnsBeforeSingleFileRefusal.writeFileSync
      fs.appendFileSync = fnsBeforeSingleFileRefusal.appendFileSync
      fs.renameSync = fnsBeforeSingleFileRefusal.renameSync
      fs.linkSync = fnsBeforeSingleFileRefusal.linkSync
      fs.copyFileSync = fnsBeforeSingleFileRefusal.copyFileSync
      fnsBeforeSingleFileRefusal = null
    }
  }
}
