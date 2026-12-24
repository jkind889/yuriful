/// <reference types="node" />
/**
 * Writing files so that a stop at any moment leaves either the old file or the new one (agent
 * canvas, Slice 2 plan, rules 15 to 17). Node only. Written for Windows and macOS: `rename` over an
 * existing file is one step on both; a directory is flushed where the system allows it.
 */
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { CannotWriteReason } from '../src/persistence/vaultApi.ts'

/** Temporary files start with this, so a sync tool skips them and the next start can find its own. */
const TEMP_PREFIX = '.yuriful-tmp-'
const TEMP_SUFFIX = '.tmp'

/** What another program holding a file looks like to `rename` on Windows (Spike 0, S2). */
const HELD = new Set(['EPERM', 'EACCES', 'EBUSY'])
/** Where hard links are not to be had (FAT and exFAT drives, some network shares). */
const NO_LINKS = new Set(['EPERM', 'ENOTSUP', 'EXDEV', 'ENOSYS', 'EINVAL', 'EMLINK'])

export const errorCode = (e: unknown): string | undefined => (e as NodeJS.ErrnoException | null)?.code

/** Rule W2: the codes of a write Yuriful is not allowed to make, and of a disk with no room. */
const NOT_ALLOWED = new Set(['EACCES', 'EPERM', 'EROFS'])
const DISK_FULL = new Set(['ENOSPC', 'EDQUOT'])

/** Rule W2: what stopped a write, told apart by the code the system gave. */
export const cannotWriteReasonOf = (code: string): CannotWriteReason => (NOT_ALLOWED.has(code) ? 'permission' : DISK_FULL.has(code) ? 'full' : 'other')

/** Rule W1: a write in `dir` that the file system refused, with the code it gave and the reason of rule W2. */
export class CannotWriteError extends Error {
  readonly reason: CannotWriteReason
  constructor(
    readonly dir: string,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'CannotWriteError'
    this.reason = cannotWriteReasonOf(code)
  }
}

/** Whether `e` is the file system's own failure, with a code of its own (`EACCES`), rather than a fault in Yuriful. */
const fromFileSystem = (e: unknown): e is NodeJS.ErrnoException & { code: string } => {
  const err = e as NodeJS.ErrnoException | null
  return typeof err?.syscall === 'string' && typeof err.code === 'string' && /^E[A-Z0-9]+$/.test(err.code)
}

/** `e`, a failure while writing in `dir`, as a `CannotWriteError` when the file system gave it a code (rule W1); otherwise `e` as it is. */
export function asCannotWrite(e: unknown, dir: string): unknown {
  return e instanceof CannotWriteError || !fromFileSystem(e) ? e : new CannotWriteError(dir, e.code, e.message)
}

/** Runs `write`, which writes in `dir`. A failure the file system gives a code throws as a `CannotWriteError` (rule W1). */
export function writingIn<T>(dir: string, write: () => T): T {
  try {
    return write()
  } catch (e) {
    throw asCannotWrite(e, dir)
  }
}

/** The bytes of an open file, at most `maxBytes` of them. Throws `tooLarge` past that, however much the file grows while it is read. */
export async function* boundedChunks(handle: fs.promises.FileHandle, maxBytes: number, tooLarge: () => Error): AsyncGenerator<Buffer> {
  let size = 0
  // `end` is the last byte read, so this asks for one byte more than is allowed.
  for await (const chunk of handle.createReadStream({ start: 0, end: maxBytes, autoClose: false }) as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > maxBytes) throw tooLarge()
    yield chunk
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** A temporary file's path in `dir`, named for `owner` so that only that owner's next start removes it. */
export function tempPath(dir: string, owner: string): string {
  return path.join(dir, `${TEMP_PREFIX}${owner}-${randomBytes(6).toString('hex')}${TEMP_SUFFIX}`)
}

/** Whether `name` is a temporary file of exactly `owner` (`naky` is not `naky-laptop`): the owner, a dash, 12 hex digits. */
const isTempOf = (name: string, owner: string): boolean => {
  if (!name.startsWith(`${TEMP_PREFIX}${owner}-`) || !name.endsWith(TEMP_SUFFIX)) return false
  return /^[0-9a-f]{12}$/.test(name.slice(TEMP_PREFIX.length + owner.length + 1, -TEMP_SUFFIX.length))
}

/** Removes the temporary files `owner` left in `dir` when it stopped part way through a write. */
export function removeStrayTemps(dir: string, owner: string): void {
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch {
    return
  }
  for (const name of names) {
    if (isTempOf(name, owner)) fs.rmSync(path.join(dir, name), { force: true })
  }
}

/** Writes `data` to `file` and flushes it to disk before returning. */
export function writeFlushed(file: string, data: string | Uint8Array, mode?: number): void {
  const fd = fs.openSync(file, 'w', mode)
  try {
    fs.writeFileSync(fd, data)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}

/** Appends `text` to `file` and flushes it. */
export function appendFlushed(file: string, text: string): void {
  const fd = fs.openSync(file, 'a')
  try {
    fs.writeFileSync(fd, text)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}

/** Flushes a directory's entries where the system allows it (not on Windows, where renames are already durable). */
export function flushDir(dir: string): void {
  let fd: number | undefined
  try {
    fd = fs.openSync(dir, 'r')
    fs.fsyncSync(fd)
  } catch {
    /* Windows refuses to open a directory this way */
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

/** Whether an error is another program holding the file (Spike 0, S2). */
export const isHeld = (e: unknown): boolean => HELD.has(errorCode(e) ?? '')

/**
 * The bytes of `file`, null when there is none, or 'busy' when another program has held it for
 * all of `waitMs` (rule 24, the grid's "held by something else"): tried again every 50 ms meanwhile.
 */
export async function readWaiting(file: string, waitMs: number): Promise<Buffer | null | 'busy'> {
  const deadline = Date.now() + waitMs
  for (;;) {
    try {
      return readOrNull(file)
    } catch (e) {
      if (!isHeld(e)) throw e
      if (Date.now() >= deadline) return 'busy'
    }
    await sleep(50)
  }
}

/**
 * Moves `temp` over `target` in one step, only while `unchanged()` says the file there is still the
 * one the move was decided on (rule 14): asked before the first try and before every retry; null
 * means it cannot be read just now. While another program holds `target` the move is refused on
 * Windows; it is tried again for up to `waitMs`. 'busy' or 'changed' leave `temp` where it is.
 */
export async function replaceWithRetry(temp: string, target: string, waitMs: number, unchanged: () => boolean | null = () => true): Promise<'moved' | 'busy' | 'changed'> {
  const deadline = Date.now() + waitMs
  for (;;) {
    const same = unchanged()
    if (same === false) return 'changed'
    if (same === true) {
      try {
        fs.renameSync(temp, target)
        return 'moved'
      } catch (e) {
        if (!isHeld(e)) throw e
      }
    }
    if (Date.now() >= deadline) return 'busy'
    await sleep(50)
  }
}

/**
 * Moves `from` to the path `to()` gives, asked again before every try, so the caller picks a name
 * that is free at that moment (B27, B30). While another program holds `from` the move is refused on
 * Windows; it is tried again for up to `waitMs` (rule 17). 'busy' leaves it where it was; any other
 * failure is thrown. Gives the path it was moved to.
 */
export async function moveWithRetry(from: string, to: () => string, waitMs: number): Promise<string | 'busy'> {
  const deadline = Date.now() + waitMs
  for (;;) {
    const target = to()
    try {
      fs.renameSync(from, target)
      return target
    } catch (e) {
      if (!isHeld(e)) throw e
    }
    if (Date.now() >= deadline) return 'busy'
    await sleep(50)
  }
}

/**
 * Puts `temp` at `target` only where no file is: false when one already is, and `temp` is then
 * left as it was. A hard link does it in one step; where links are not to be had, it checks first
 * and moves (a file appearing in between is the one gap left).
 */
export function placeNew(temp: string, target: string): boolean {
  try {
    fs.linkSync(temp, target)
  } catch (e) {
    const code = errorCode(e)
    if (code === 'EEXIST') return false
    if (!NO_LINKS.has(code ?? '')) throw e
    if (fs.existsSync(target)) return false
    fs.renameSync(temp, target)
    return true
  }
  fs.rmSync(temp, { force: true })
  return true
}

/** The names in `dir`, or none when it does not exist. */
export function listNames(dir: string): string[] {
  try {
    return fs.readdirSync(dir)
  } catch (e) {
    if (errorCode(e) === 'ENOENT') return []
    throw e
  }
}

/** The bytes of `file`, or null when there is none. */
export function readOrNull(file: string): Buffer | null {
  try {
    return fs.readFileSync(file)
  } catch (e) {
    if (errorCode(e) === 'ENOENT') return null
    throw e
  }
}
