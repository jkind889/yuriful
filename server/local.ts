/// <reference types="node" />
/**
 * What one computer keeps for itself in a vault (agent canvas, Slice 2 plan, rules 5, 6a, 22 and
 * 22b): `.yuriful/local/<device>/` holds the access token, the mark that Yuriful is running, the
 * device name with a format number, and (written by `vault.ts`) the history and the server's own
 * copy of each board. Node only.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { errorCode, readOrNull } from './files.ts'

/** The format of what one computer keeps under its own folder. */
export const LOCAL_FORMAT = 1

export class VaultError extends Error {
  constructor(
    readonly code: 'not-a-vault' | 'not-a-folder' | 'running' | 'newer-local',
    message: string,
  ) {
    super(message)
    this.name = 'VaultError'
  }
}

/**
 * Rule 22: the device's name, in lower case and without a trailing `.local`, made into a name every
 * file system takes (it names this computer's folder). This computer's own name when none is given.
 */
export function deviceName(raw: string = os.hostname()): string {
  const name = raw
    .normalize('NFC')
    .toLowerCase()
    .replace(/\.local$/, '')
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
  return name === '' ? 'this-computer' : name.slice(0, 60)
}

const readJson = (file: string): Record<string, unknown> | null => {
  const bytes = readOrNull(file)
  if (!bytes) return null
  try {
    const v: unknown = JSON.parse(bytes.toString('utf8'))
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** Creates this computer's folder when it is missing and gives its token, made the first time (rule 28). */
export function openLocal(folder: string, device: string): { dir: string; token: string } {
  const localRoot = path.join(folder, '.yuriful', 'local')
  const dir = path.join(localRoot, device)
  fs.mkdirSync(dir, { recursive: true })
  // Rule 6a: nothing under `.yuriful/local/` is ever committed.
  const ignore = path.join(localRoot, '.gitignore')
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n')

  const stateFile = path.join(dir, 'state.json')
  const state = readJson(stateFile)
  if (state && typeof state.format === 'number' && state.format > LOCAL_FORMAT) {
    throw new VaultError('newer-local', `This computer's files in ${path.basename(folder)} were written by a newer Yuriful.`)
  }
  if (!state || state.device !== device || state.format !== LOCAL_FORMAT) {
    fs.writeFileSync(stateFile, `${JSON.stringify({ format: LOCAL_FORMAT, device })}\n`)
  }

  const tokenFile = path.join(dir, 'token')
  let token = readOrNull(tokenFile)?.toString('utf8').trim() ?? ''
  if (!/^[0-9a-f]{64}$/.test(token)) {
    token = randomBytes(32).toString('hex')
    fs.writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 })
  }
  return { dir, token }
}

/** The servers of this process that are running, by instance. A mark from this process is live only while its instance is here. */
const liveInstances = new Set<string>()

interface RunningMark {
  pid?: unknown
  host?: unknown
  instance?: unknown
  port?: unknown
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return errorCode(e) === 'EPERM'
  }
}

function answersOn(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port })
    const done = (yes: boolean) => {
      socket.destroy()
      resolve(yes)
    }
    socket.setTimeout(500, () => done(true)) // something is there, only slow: count it as running
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

/** Rule 5: a mark left by a process that died, or written on another computer, does not count. */
async function markIsLive(mark: RunningMark): Promise<boolean> {
  if (typeof mark.pid !== 'number' || mark.host !== os.hostname()) return false
  if (mark.pid === process.pid) return typeof mark.instance === 'string' && liveInstances.has(mark.instance)
  if (!processAlive(mark.pid)) return false
  return typeof mark.port === 'number' && mark.port > 0 ? answersOn(mark.port) : true
}

/**
 * Rule 5, looked at without touching anything: a live Yuriful on this folder on this computer,
 * whatever device name it runs as, or null.
 */
export async function findRunning(folder: string): Promise<VaultError | null> {
  const localRoot = path.join(folder, '.yuriful', 'local')
  let dirs: string[]
  try {
    dirs = fs.readdirSync(localRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  } catch {
    return null
  }
  for (const dir of dirs) {
    const found = readJson(path.join(localRoot, dir, 'running.json'))
    if (found && (await markIsLive(found))) return runningError(found, path.basename(folder))
  }
  return null
}

/**
 * Slice 6 plan, L8: the port and token of the Yuriful running on this folder on this computer, for the
 * agent tools to reach it; null when none is. Reads the running mark and the token beside it, and
 * writes nothing at all.
 */
export async function findRunningVault(folder: string): Promise<{ port: number; token: string; boardDesign: boolean; customStyles: boolean } | null> {
  const localRoot = path.join(folder, '.yuriful', 'local')
  let dirs: string[]
  try {
    dirs = fs.readdirSync(localRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  } catch {
    return null
  }
  for (const dir of dirs) {
    const found = readJson(path.join(localRoot, dir, 'running.json'))
    if (!found || typeof found.port !== 'number' || !(found.port > 0)) continue
    let token = ''
    try {
      token = readOrNull(path.join(localRoot, dir, 'token'))?.toString('utf8').trim() ?? ''
    } catch {
      /* unreadable: not this one */
    }
    if (/^[0-9a-f]{64}$/.test(token) && (await markIsLive(found))) return { port: found.port, token, boardDesign: found.boardDesign === true, customStyles: found.customStyles === true }
  }
  return null
}

const runningError = (found: RunningMark, folderName: string): VaultError => {
  const where = typeof found.port === 'number' ? ` at http://127.0.0.1:${found.port}` : ''
  return new VaultError('running', `Yuriful is already running on ${folderName}${where} (process ${String(found.pid)}).`)
}

/**
 * Point 5 of the 2c section: a device name given with `--device` is remembered on this computer, in
 * a file named by the computer's own name (`.yuriful/local/<computer>.device`), so two computers
 * sharing the folder never write the same file.
 */
const rememberedDeviceFile = (folder: string): string => path.join(folder, '.yuriful', 'local', `${deviceName()}.device`)

/** The device name remembered on this computer for this folder, or null. */
export function rememberedDevice(folder: string): string | null {
  const name = readOrNull(rememberedDeviceFile(folder))?.toString('utf8').trim() ?? ''
  return name === '' ? null : deviceName(name)
}

export function rememberDevice(folder: string, device: string): void {
  if (rememberedDevice(folder) === device) return
  fs.writeFileSync(rememberedDeviceFile(folder), `${device}
`)
}

export interface Running {
  /** Writes the port into the mark once the server listens, so the next start can tell a live one. */
  announce(port: number): void
  /** Removes the mark: Yuriful stopped and tidied up. */
  release(): void
  /** Forgets this instance without touching the mark, as a process that died would. */
  abandon(): void
}

/** Rule 5: marks this computer's folder as running, or refuses with the running one named. */
export async function markRunning(dir: string, folderName: string): Promise<Running> {
  const file = path.join(dir, 'running.json')
  const found = readJson(file)
  if (found && (await markIsLive(found))) throw runningError(found, folderName)
  const instance = randomUUID()
  const write = (port?: number) =>
    fs.writeFileSync(file, `${JSON.stringify({ pid: process.pid, host: os.hostname(), instance, ...(port !== undefined && { port }), startedAt: Date.now(), boardDesign: true, customStyles: true })}\n`)
  write()
  liveInstances.add(instance)
  return {
    announce: (port) => write(port),
    release: () => {
      liveInstances.delete(instance)
      if (readJson(file)?.instance === instance) fs.rmSync(file, { force: true })
    },
    abandon: () => {
      liveInstances.delete(instance)
    },
  }
}
