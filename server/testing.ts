/// <reference types="node" />
/** Shared by the server's own tests. */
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
