/**
 * Versions (agent canvas, Slice 15): this computer's saved history of one board, for
 * `GET /api/boards/<file>/versions?id=<boardId>`. Reads only: nothing here writes a file, records a
 * history line, repairs a history, reads a note or looks at another board. The board file is read
 * directly, never through the vault's own reading of it, which records a change made outside.
 */
import path from 'node:path'
import { readBoardFile } from '../src/model/boardFile.ts'
import type { Op } from '../src/model/ops.ts'
import type { SavedVersions } from '../src/model/savedVersions.ts'
import { findImageFiles } from '../src/model/vaultNames.ts'
import type { HistoryLine } from '../src/persistence/vaultApi.ts'
import { listNames, readWaiting } from './files.ts'
import { isBoardFileName } from './vault.ts'
import type { Vault } from './vault.ts'

export type BoardVersionsRefusal = 'gone' | 'other' | 'busy' | 'unreadable' | 'broken'

/** Why the versions of a board cannot be shown, in a sentence a person can read. */
export class BoardVersionsError extends Error {
  constructor(
    readonly reason: BoardVersionsRefusal,
    message: string,
  ) {
    super(message)
    this.name = 'BoardVersionsError'
  }
}

/** Checks that `file` in `boards/` is the board `id` now. */
async function checkBoard(vault: Vault, file: string, id: string): Promise<void> {
  const boards = path.join(vault.folder, 'boards')
  const gone = new BoardVersionsError('gone', 'This board is no longer in the folder, so its versions cannot be shown.')
  if (!isBoardFileName(file) || path.basename(file) !== file || /[\\/]/.test(file) || !listNames(boards).includes(file)) throw gone
  const bytes = await readWaiting(path.join(boards, file), 2000)
  if (bytes === 'busy') throw new BoardVersionsError('busy', 'Another program is using this board file. Try opening its versions again in a moment.')
  if (bytes === null) throw gone
  const read = readBoardFile(bytes.toString('utf8'))
  if (!read.ok) throw new BoardVersionsError('unreadable', read.reason === 'newer' ? 'This board was saved by a newer Yuriful, so its versions cannot be shown.' : 'This board file cannot be read, so its versions cannot be shown.')
  if (read.meta.id !== id) throw new BoardVersionsError('other', 'This file now holds a different board. Open the board again to see its versions.')
}

/** Every asset (image, video, poster, keyframe) a save names, in the order they first appear. */
function imagesNamed(entries: readonly HistoryLine[]): Set<string> {
  const ids = new Set<string>()
  const add = (v: unknown) => typeof v === 'string' && v !== '' && ids.add(v)
  const addList = (v: unknown) => {
    if (Array.isArray(v)) for (const item of v) add(item)
  }
  for (const line of entries) {
    for (const op of line.ops as Op[]) {
      if (op.op === 'add' && 'type' in op.record) {
        if (op.record.type === 'image') add(op.record.assetId)
        else if (op.record.type === 'video') {
          add(op.record.assetId)
          add(op.record.posterAssetId)
          addList(op.record.keyframeAssetIds)
        }
      } else if (op.op === 'set') {
        add(op.set?.assetId)
        add(op.set?.posterAssetId)
        addList(op.set?.keyframeAssetIds)
      }
    }
  }
  return ids
}

/** This computer's history of the board `id` in `file`, oldest save first, with the files of every image it names. */
export async function boardVersions(vault: Vault, file: string, id: string): Promise<SavedVersions> {
  await checkBoard(vault, file, id)
  let entries: HistoryLine[]
  try {
    entries = await vault.history(file)
  } catch {
    throw new BoardVersionsError('broken', 'The saved history of this board is damaged, so its versions cannot be shown. The board itself is unchanged.')
  }
  await checkBoard(vault, file, id) // the history read is the board's still, not one moved in meanwhile
  const found = findImageFiles(imagesNamed(entries), listNames(path.join(vault.folder, 'assets')))
  return { entries, images: [...found] }
}
