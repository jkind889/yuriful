import type { BoardAppearance } from './appearance.ts'
import type { FrameLayout, RowSize } from './frameLayout.ts'

/** In-memory document version. The wire format may be older; see `StoredDoc`. */
export const DOC_VERSION = 3
export const DEFAULT_TITLE = 'Untitled board'

/** The video types a board can hold (Slice V1). */
export const VIDEO_MIME_TYPES = ['video/mp4', 'video/webm'] as const
/** The largest video a folder (vault) board takes. */
export const VIDEO_VAULT_MAX_BYTES = 250 * 1024 * 1024
/** The largest video fetched from a web address. */
export const VIDEO_REMOTE_MAX_BYTES = 100 * 1024 * 1024
/** The largest video the browser's own storage (IndexedDB) takes. */
export const VIDEO_IDB_MAX_BYTES = 50 * 1024 * 1024
/** The most keyframes a video keeps for agents. */
export const MAX_VIDEO_KEYFRAMES = 8

/** True for a video type a board can hold (`video/mp4`, `video/webm`), whatever its parameters or case. */
export function isVideoMime(type: string): boolean {
  const base = String(type ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  return base === 'video/mp4' || base === 'video/webm'
}

export interface RecordBase {
  /** Stable identity across undo/redo and reloads. */
  id: string
  /**
   * The short label code (two or three characters, unique on the board) that pictures and the reading
   * form show beside the item (rules L1 to L4 of the Slice 6 plan, `src/model/itemCodes.ts`). Given
   * when the tab saves and kept for good; absent on a board written before codes.
   */
  code?: string
  /** Top-left of the object in scene coordinates (before rotation). */
  left: number
  top: number
  /** Degrees, clockwise. */
  angle: number
  /**
   * The frame that owns this object, if any. Ownership is stored, never recomputed:
   * an owner need not contain the object, and an object inside a frame need not be owned by it.
   */
  frameId?: string
  /**
   * Locked: it cannot be grabbed, selected on the canvas or changed until it is unlocked
   * (from the layer list or the inspector). Only ever `true`; absent means unlocked.
   */
  locked?: true
  /**
   * Two columns wide in a masonry frame (rule Y2 of the Slice 8 plan). Only ever `2`; absent means
   * one column. Kept when layout is turned off; removed when the item stops belonging to a frame (Y44).
   */
  span?: 2
  /**
   * The masonry column the item remembers (rule M3), a whole number from 0. Only masonry reads it.
   * Removed when layout is turned off or when the item stops belonging to a frame.
   */
  column?: number
}

/** A rectangle of an original image, in its source pixels ((0, 0) is its top-left). */
export interface CropRect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * A pin (agent canvas spec rules 71, 72, R1; `src/model/imagePins.ts`): a note on a region of an image's
 * original picture, in its source pixels like a crop, so moving, resizing or cropping the image never moves
 * it. Its id is unique among its image's pins. Its words are plain text, trimmed, 1 to 2000 characters.
 */
export interface ImagePin {
  id: string
  region: CropRect
  words: string
}

export interface ImageRecord extends RecordBase {
  type: 'image'
  /** Key into the asset store; bytes are never inlined in the document. */
  assetId: string
  agentDescription?: string
  scaleX: number
  scaleY: number
  /**
   * The visible part of the original image, in source pixels. Absent: the whole image. The
   * original bytes are never changed. With a crop, `left`/`top` are the top-left of the
   * displayed (cropped) box and the displayed size is `crop.width * scaleX` by
   * `crop.height * scaleY`. Never stored when it is the whole image.
   */
  crop?: CropRect
  /**
   * The size of the original picture in pixels, written by the tab when it saves (rules Z2 and Z3 of
   * the Slice 4 plan, `src/model/sizes.ts`), so that whatever reads the board without a browser knows
   * where the image's edges are. Both or neither, each a finite number above zero. Never part of a
   * history step; absent on a board written before them.
   */
  sourceWidth?: number
  sourceHeight?: number
  /** The image's pins, in the order they were made. Never stored empty. */
  pins?: ImagePin[]
}

/**
 * A video (Slice V1). Placed and sized like an image without a crop: its displayed size is
 * `sourceWidth * scaleX` by `sourceHeight * scaleY`. Playback settings are stored only when they
 * differ from the default (looping, muted).
 */
export interface VideoRecord extends RecordBase {
  type: 'video'
  /** Key into the asset store for the video file (.mp4 / .webm). */
  assetId: string
  /** Optional poster image asset id (WebP/PNG shown at rest and in Layers/Frame Tour). */
  posterAssetId?: string
  /** Optional evenly-spaced keyframe image asset ids for agent inspection (max 8, stored in order). */
  keyframeAssetIds?: string[]
  agentDescription?: string
  scaleX: number
  scaleY: number
  /** Natural pixel dimensions of the video (finite > 0). */
  sourceWidth?: number
  sourceHeight?: number
  /** Duration in seconds (finite > 0). */
  durationSec?: number
  /** Timestamp in seconds the poster frame was captured from (finite >= 0). */
  posterTimeSec?: number
  /** Absent means looping (default true); only ever stored when `false`. */
  loop?: false
  /** Absent means muted (default true); only ever stored when `false`. */
  muted?: false
  /** Optional loop trim start in seconds (finite >= 0; omitted if 0 without trimEndSec or invalid). */
  trimStartSec?: number
  /** Optional loop trim end in seconds (finite > 0; must be > trimStartSec when both set). */
  trimEndSec?: number
}

/** A named font choice. The board stores the id, never a font name (see src/editor/fonts.ts). */
export type BuiltinFont = 'sans' | 'serif' | 'mono' | 'hand' | 'display'
export type FontId = BuiltinFont | import('./fontLibrary.ts').LibraryFont['id']

/** An attached caption's side. The default (below the image) has no stored value. */
export type CaptionSide = 'top' | 'left' | 'right'

/**
 * Formatting on a range of a text's characters. Offsets are UTF-16 code units into the
 * text; a span may cross a line break. Marks are present only when on, and a font only
 * when different from the box font. See src/model/richText.ts for the
 * canonical form every stored and in-memory span list is in.
 */
export interface TextSpan {
  start: number
  end: number
  bold?: true
  italic?: true
  underline?: true
  strike?: true
  font?: FontId
  /** A link to a frame of the same board: its id (1 to 64 characters). A character has at most one. */
  link?: string
}

/** An inline mark of a rich text run. `code` exists only in the rich (`blocks`) form. */
export type TextMark = 'bold' | 'italic' | 'underline' | 'strike' | 'code'

/** A run of characters with the same formatting, inside a paragraph or heading of `blocks`. */
export interface InlineRun {
  /** Non-empty text; never contains '\n'. */
  text: string
  bold?: true
  italic?: true
  underline?: true
  strike?: true
  code?: true
  /** Present only when different from the box's base font. */
  font?: FontId
  /** A link to a frame of the same board (see `TextSpan.link`). Mutually exclusive with `url`. */
  link?: string
  /** A web link (`http://` or `https://`). Mutually exclusive with `link`. */
  url?: string
}

/** An explicit line break inside a paragraph (`Shift+Enter` or a hand-wrapped note line). */
export interface HardBreakInline {
  type: 'hardBreak'
}

/** One inline item of a paragraph: a formatted text run or a hard line break. */
export type InlineNode = InlineRun | HardBreakInline

export const isHardBreakInline = (node: InlineNode): node is HardBreakInline => 'type' in node && node.type === 'hardBreak'

export interface ListItemNode {
  /** Non-empty. */
  blocks: BlockNode[]
}

export interface TaskItemNode {
  checked: boolean
  /** Non-empty. */
  blocks: BlockNode[]
}

/** A block of a rich text. See src/model/textDoc.ts for validation and the canonical form. */
export type BlockNode =
  /** `content` is omitted when the paragraph is empty. */
  | { type: 'paragraph'; content?: InlineNode[] }
  | { type: 'heading'; level: 1 | 2 | 3; content?: InlineRun[] }
  | { type: 'bulletList'; items: ListItemNode[] }
  /** `start` is omitted when it is 1; `0` and values >= 2 are stored explicitly. */
  | { type: 'orderedList'; start?: number; items: ListItemNode[] }
  | { type: 'taskList'; items: TaskItemNode[] }
  | { type: 'blockquote'; blocks: BlockNode[] }
  | { type: 'codeBlock'; text: string }
  | { type: 'divider' }
  /** Preserved Markdown block (tables, H4–H6, frontmatter, footnotes, raw HTML, oversized note). */
  | { type: 'rawBlock'; text: string }
  /** Preserved HTML comment block, rendered dimmed. */
  | { type: 'htmlComment'; text: string }
  /** Standalone vault-relative image line (`![alt](src)`). */
  | { type: 'noteImage'; raw: string; alt: string; src: string }

/**
 * Formatting fields are absent when they have their default, so a plain text has exactly
 * the milestone 1 keys.
 */
export interface TextRecord extends RecordBase {
  type: 'text'
  /** Always a string. With `blocks`, it is their plain-text projection (`plainTextOf`). */
  text: string
  /** The box's own size; headings are drawn larger (see HEADING_SCALE). */
  fontSize: number
  /** Wrapping width in scene units. */
  width: number
  /** Drawn minimum height in scene units, possibly zero for a flat drag. Absent on click-created and older boxes. */
  minHeight?: number
  /** A fixed, scrollable height in scene units. Absent: the box grows with its text. */
  height?: number
  /**
   * A text that grows with its words (no `height`): the height its box was last drawn at, in scene
   * units (the sheet's, on paper), before rotation. Written by the tab when it saves (rules Z1 and Z3
   * of the Slice 4 plan, `src/model/sizes.ts`); never on a text with a fixed height, never part of a
   * history step, absent on a board written before it.
   */
  drawnHeight?: number
  /** Absent: 'sans'. */
  font?: FontId
  /** Absent: left. */
  align?: 'center' | 'right'
  /** `#rrggbb`, lower case. Absent: the default ink. */
  color?: string
  /** Present only when `blocks` is absent (the compact form). */
  spans?: TextSpan[]
  /** Heading level (0 to 3) per paragraph (`text.split('\n')`), trailing zeros trimmed. Present only when `blocks` is absent. */
  headings?: number[]
  /** Present only when the text uses blocks other than paragraphs and headings, or the inline `code` mark. */
  blocks?: BlockNode[]
  /** Paper background and padding. Absent: bare text. */
  surface?: 'card'
  captionOf?: string
  captionSide?: CaptionSide
  /** Fraction along the edge at the center of the caption. Absent uses legacy alignment. */
  captionPosition?: number
  /** A text-box fill that survives detaching the caption. */
  captionBackground?: string
  /** Forward-slash relative path of the linked `.md` file under `notes/` (note card). */
  noteFile?: string
  /**
   * How many times larger a tile of a Rows frame is drawn than its own size (rule R5 of the Slice 8
   * plan): a positive, finite number, absent meaning 1. Only on a text that belongs to a Rows frame or
   * is the caption of a picture that does; everything else stored for the text is its own, unscaled.
   */
  scale?: number
}

export type ObjectRecord = ImageRecord | VideoRecord | TextRecord

/** A named, unrotated rectangle in scene coordinates. */
export interface FrameRecord {
  id: string
  /** As on content: the short label code (`RecordBase.code`). */
  code?: string
  name: string
  /** A six-digit hex colour or 'transparent'. Absent keeps the theme's sheet. */
  fill?: string
  left: number
  top: number
  width: number
  height: number
  /** As on content: only ever `true`; absent means unlocked. */
  locked?: true
  /** How the frame keeps its contents arranged (rule Y1 of the Slice 8 plan). Absent means freeform. */
  layout?: FrameLayout
  /** Masonry columns, a whole number from 1 to 8 (rule Z1); absent means 3. Kept when the layout changes. */
  columns?: number
  /** The row size of a Rows frame (rules Z1, R2); absent means Medium. Kept when the layout changes. */
  rowSize?: RowSize
}

/** Which edge of a frame a visual wire attaches to. */
export type FrameEdge = 'top' | 'right' | 'bottom' | 'left'

/**
 * A visual curved wire connecting the edges of two frames, or of two cards (agent canvas spec X3).
 * Independent of inline text links and of movement (connected things move freely and the wire
 * stretches). Despite their names, `fromFrameId` and `toFrameId` are the ids of the two ends: both
 * frames or both cards (pictures or texts), never one of each. A wire between two cards counts as a
 * link from `fromFrameId` to `toFrameId`.
 */
export interface FrameWireRecord {
  id: string
  /** The id of the frame or card the wire leaves. */
  fromFrameId: string
  fromEdge: FrameEdge
  /** The id of the frame or card the wire goes to: the same kind as `fromFrameId`. */
  toFrameId: string
  toEdge: FrameEdge
  /** Optional arrowhead at the target (`toFrameId`) edge. Only ever `true`; absent means plain curve. */
  arrow?: true
}

export interface Viewport {
  zoom: number
  panX: number
  panY: number
}

/**
 * The board as the app holds it. `frames` and `objects` are each in z-order, back to
 * front; every frame sits behind every object. `wires` is omitted when empty.
 */
export interface BoardDoc {
  version: typeof DOC_VERSION
  title: string
  frames: FrameRecord[]
  objects: ObjectRecord[]
  wires?: FrameWireRecord[]
  viewport: Viewport
  appearance?: BoardAppearance
}

/** What undo/redo and gestures snapshot: everything on the canvas, nothing about the view. */
export type Scene = Pick<BoardDoc, 'frames' | 'objects' | 'wires'>

/** Exactly the shape milestone 1 wrote. Still written for any board without frames. */
export interface StoredDocV1 {
  version: 1
  title: string
  objects: Array<Omit<ImageRecord, 'frameId'> | Omit<TextRecord, 'frameId'>>
  viewport: Viewport
  appearance?: BoardAppearance
}

export interface StoredDocV2 {
  version: 2
  title: string
  frames: FrameRecord[]
  objects: ObjectRecord[]
  viewport: Viewport
  appearance?: BoardAppearance
}

/** Written only for a board with a text that uses `blocks`, `height` or `surface` (and no wires). `frames` is always present. */
export interface StoredDocV3 {
  version: 3
  title: string
  frames: FrameRecord[]
  objects: ObjectRecord[]
  viewport: Viewport
  appearance?: BoardAppearance
}

/**
 * Written only for a board with visual wires (between frames or between cards). `frames` and `wires`
 * are always present, `frames` even when empty.
 * Promotes IndexedDB to version 4 so older builds (which stop at version 3) fail closed
 * read-only instead of stripping wires on save.
 */
export interface StoredDocV4 {
  version: 4
  title: string
  frames: FrameRecord[]
  objects: ObjectRecord[]
  wires: FrameWireRecord[]
  viewport: Viewport
  appearance?: BoardAppearance
}

/**
 * Written only for a board with a video (Slice V1). `frames` is always present, even when empty;
 * `wires` only when there are any. Promotes IndexedDB to version 5 so older builds (which stop at
 * version 4) fail closed read-only instead of dropping videos on save.
 */
export interface StoredDocV5 {
  version: 5
  title: string
  frames: FrameRecord[]
  objects: ObjectRecord[]
  wires?: FrameWireRecord[]
  viewport: Viewport
  appearance?: BoardAppearance
}

/** The document as stored on disk. */
export type StoredDoc = StoredDocV1 | StoredDocV2 | StoredDocV3 | StoredDocV4 | StoredDocV5

export interface StoredAsset {
  id: string
  name: string
  type: string
  /** Present for in-memory/IndexedDB assets and loaded images; 0-byte ArrayBuffer when `url` streams from vault. */
  bytes: ArrayBuffer
  /** Optional streaming URL (e.g. `/api/assets/<file>`) for vault-backed video so loading never buffers 250 MB into JS RAM. */
  url?: string
  /** Optional Blob/File for newly imported large local videos so HTTP upload can stream without duplicating into a Uint8Array. */
  blob?: Blob
}

export type SaveState =
  | { kind: 'loading' }
  /** Fresh board, nothing has been written yet. */
  | { kind: 'new' }
  | { kind: 'dirty' }
  | { kind: 'saving' }
  | { kind: 'saved'; at: number }
  /** `unreachable`: Yuriful's server could not be reached (rule 29); the save is tried again by itself. */
  | { kind: 'error'; message: string; unreachable?: true }
  /** Saving is switched off (storage unavailable or stored board unreadable). */
  | { kind: 'unavailable'; message: string }
