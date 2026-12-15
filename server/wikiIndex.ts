import { wikiBoard, type WikiIndex } from '../src/model/wikiIndex.ts'
import { markdownWikiLinks } from '../src/model/wikiLinks.ts'
import { noteKey, readSafeNoteFile, realNotesFolder, walkSafeNotesDir } from './notes.ts'
import { readableBoards } from './readingFolder.ts'

/** X5. An unplaced file can still link here. Read the Markdown itself, even if
 * a closed board's note card has not seen the latest change. No index to sync. */
export async function wikiIndex(folder: string): Promise<WikiIndex> {
  const root = realNotesFolder(folder)
  const notes = root ? walkSafeNotesDir(root).map(({ rel: path }) => {
    const content = readSafeNoteFile(root, path)
    return { path, links: content?.includes('[[') ? markdownWikiLinks(content).map(l => l.target) : [] }
  }) : []
  const files = new Map(notes.map(n => [noteKey(n.path), n.links]))
  const boards = (await readableBoards(folder)).map(({ id, file, doc }) => {
    const board = wikiBoard(id, file, doc.title, doc)
    for (const card of board.cards) {
      if (card.noteFile) card.links = files.get(noteKey(card.noteFile)) ?? card.links
    }
    return board
  })
  return { notes, boards }
}
