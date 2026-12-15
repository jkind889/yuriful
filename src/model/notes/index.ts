export { MAX_NOTE_BYTES, isHardBreak } from './types.ts'
export type {
  CodeFenceMeta,
  HardBreakStyle,
  NoteBlock,
  NoteDocument,
  NoteHardBreak,
  NoteInline,
  NoteListItem,
  NoteRun,
  NoteTaskItem,
  SourceSpan,
} from './types.ts'

export {
  canonicalNoteBlock,
  canonicalNoteBlocks,
  fontIdFromNoteAttr,
  fontIdToNoteAttr,
  isValidWebUrl,
  isVaultRelativeImageSrc,
  readNoteMarkdown,
  utf8ByteLength,
} from './noteMarkdown.ts'

export type { NoteReadOptions } from './types.ts'
export { blocksToNoteDoc, noteDocToBlocks, noteDocToPlainText, stripFrameLinks, writeNoteMarkdown } from './noteWrite.ts'

export { mergeNoteLines } from './noteMerge.ts'
export type { MergeResult, MergedLine } from './noteMerge.ts'

export { noteFileName, sanitizeNoteName, suggestNoteName } from './noteNames.ts'

export { cardOfNote, extraNoteCards } from './noteCards.ts'
