import type { FontId } from '../types.ts'

/** Pure Markdown note model (Agent Canvas Slice 5, Step 5a). Zero Node/DOM imports. */

/** Files over 256 KB open as a single rawBlock without invoking the Markdown parser (N6). */
export const MAX_NOTE_BYTES = 256 * 1024

/** Line-break syntax preserved from source; breaks made in Yuriful (Shift+Enter) use `'newline'`. */
export type HardBreakStyle = 'newline' | 'two-spaces' | 'backslash'

export interface NoteRun {
  /** Non-empty text; never contains `\n` or `\r`. */
  text: string
  bold?: true
  italic?: true
  underline?: true
  strike?: true
  code?: true
  font?: FontId
  /** Web link (`http://` or `https://`). */
  url?: string
}

export interface NoteHardBreak {
  type: 'hardBreak'
  style?: HardBreakStyle
}

export type NoteInline = NoteRun | NoteHardBreak

export const isHardBreak = (inline: NoteInline): inline is NoteHardBreak =>
  'type' in inline && inline.type === 'hardBreak'

/** Half-open 0-based line range `[startLine, endLine)` and UTF-16 offset range in source. */
export interface SourceSpan {
  startLine: number
  endLine: number
  startOffset: number
  endOffset: number
}

/** Original opening/closing fence lines of a fenced code block (preserves language on edit, N5). */
export interface CodeFenceMeta {
  open: string
  close: string | null
  lang?: string
}

export interface NoteListItem {
  blocks: NoteBlock[]
  span?: SourceSpan
  markerPrefix?: string
  contPrefix?: string
}

export interface NoteTaskItem {
  checked: boolean
  blocks: NoteBlock[]
  span?: SourceSpan
  markerPrefix?: string
  contPrefix?: string
}

export type NoteBlock =
  | { type: 'paragraph'; content?: NoteInline[]; span?: SourceSpan }
  | { type: 'heading'; level: 1 | 2 | 3; content?: NoteInline[]; span?: SourceSpan }
  | { type: 'bulletList'; items: NoteListItem[]; span?: SourceSpan }
  /** `start` is omitted when 1; `0` and values >= 2 are stored explicitly (Spike 1 Q7). */
  | { type: 'orderedList'; start?: number; items: NoteListItem[]; span?: SourceSpan }
  | { type: 'taskList'; items: NoteTaskItem[]; span?: SourceSpan }
  | { type: 'blockquote'; blocks: NoteBlock[]; span?: SourceSpan; quotePrefixes?: string[] }
  | { type: 'codeBlock'; text: string; lang?: string; fence?: CodeFenceMeta; span?: SourceSpan }
  | { type: 'divider'; span?: SourceSpan }
  | { type: 'rawBlock'; kind: string; text: string; span?: SourceSpan }
  | { type: 'htmlComment'; text: string; span?: SourceSpan }
  | { type: 'noteImage'; raw: string; alt: string; src: string; span?: SourceSpan }

export interface NoteDocument {
  blocks: NoteBlock[]
  source?: string
  eol?: '\n' | '\r\n'
  oversized?: boolean
  /** Snapshot of originally parsed blocks for differential comparison when `original` is omitted. */
  originalBlocks?: NoteBlock[]
}
