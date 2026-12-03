/// <reference types="node" />
/** Shared by the server's own tests. */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeBoardFile } from '../src/model/boardFile.ts'
import type { BoardState } from '../src/model/ops.ts'
import { DEFAULT_TITLE } from '../src/model/types.ts'
import type { SaveRequest } from '../src/persistence/vaultApi.ts'

export const tempDir = (prefix = 'yuriful-server-'): string => fs.mkdtempSync(path.join(os.tmpdir(), prefix))
export const removeDir = (dir: string): void => fs.rmSync(dir, { recursive: true, force: true })
export const sha = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex')

export const board = (title: string, objects: BoardState['objects'] = []): BoardState => ({ title, frames: [], objects })
export const note = (id: string, text: string, left = 10): BoardState['objects'][number] => ({ type: 'text', id, left, top: 10, angle: 0, text, fontSize: 16, width: 200 })
export const picture = (id: string, assetId: string): BoardState['objects'][number] => ({ type: 'image', id, left: 0, top: 0, angle: 0, assetId, scaleX: 1, scaleY: 1 })
export const EMPTY: BoardState = { title: DEFAULT_TITLE, frames: [], objects: [] }

/** A whole-board save of `state`, as the tab builds it. */
export function wholeSave(state: BoardState, base: string | null, device: string, id = 'board-1'): SaveRequest & { text: string } {
  const text = writeBoardFile(state, { id, savedBy: device })
  if (text === null) throw new Error('board would not load')
  return { base, rev: sha(text), text }
}

/**
 * Holds `file` open with no sharing at all, as some programs do (Windows only): reading it, writing
 * it and moving over it all fail until the returned function lets go. Node cannot open a file this
 * way, so a PowerShell child holds it.
 */
export function holdExclusively(file: string): Promise<() => Promise<void>> {
  const quoted = file.replace(/'/g, "''")
  const script = `$f = [System.IO.File]::Open('${quoted}', 'Open', 'ReadWrite', 'None'); [Console]::Out.WriteLine('held'); [Console]::Out.Flush(); [void][Console]::In.ReadLine(); $f.Close()`
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: ['pipe', 'pipe', 'inherit'] })
  return new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code) => reject(new Error(`PowerShell let go before holding the file (${String(code)}).`)))
    child.stdout.on('data', (data: Buffer) => {
      if (!data.toString('utf8').includes('held')) return
      resolve(
        () =>
          new Promise<void>((done) => {
            child.once('exit', () => done())
            child.stdin.end('\n')
          }),
      )
    })
  })
}
