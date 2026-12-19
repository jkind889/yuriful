import fs from 'node:fs'
import path from 'node:path'
import { flushDir, tempPath, writeFlushed, writingIn } from './files.ts'

/** A board's permission lives in this vault, separate from its contents and history. */
export class DirectEditsStore {
  private readonly dir: string
  private readonly file: string

  constructor(folder: string, private readonly device = 'local') {
    this.dir = path.join(folder, '.yuriful')
    this.file = path.join(this.dir, 'direct-edits.json')
  }

  private read(): Set<string> {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (data?.version === 1 && Array.isArray(data.boards) && data.boards.every((id: unknown) => typeof id === 'string' && id.length > 0)) {
        return new Set(data.boards)
      }
    } catch {
      // Missing, unreadable or malformed permissions never grant access.
    }
    return new Set()
  }

  has(boardId: string): boolean {
    return this.read().has(boardId)
  }

  set(boardId: string, enabled: boolean): void {
    // Keep the whole read/modify/replace synchronous across different boards' save queues.
    const boards = this.read()
    if (enabled) boards.add(boardId)
    else boards.delete(boardId)
    writingIn(this.dir, () => {
      fs.mkdirSync(this.dir, { recursive: true })
      const temp = tempPath(this.dir, this.device)
      try {
        writeFlushed(temp, JSON.stringify({ version: 1, boards: [...boards] }) + '\n')
        fs.renameSync(temp, this.file)
        flushDir(this.dir)
      } catch (e) {
        fs.rmSync(temp, { force: true })
        throw e
      }
    })
  }
}
