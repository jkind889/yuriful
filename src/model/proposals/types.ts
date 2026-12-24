import type { StylePatch, StyleTarget } from './style.ts'
import type { FrameLayout } from '../frameLayout.ts'
import type { CropRect, FontId, FrameRecord, FrameWireRecord, ImageRecord, ObjectRecord, TextRecord, VideoRecord } from '../types.ts'
import type { Rect } from '../viewport.ts'

/**
 * Stored proposal types and resolved item shapes (agent canvas, Slice 7, rules A1, A2, A6, A7, A20, A26).
 * Pure types: no DOM, Fabric, Node or server imports.
 */

/** Where a proposed addition or move goes, in words (rule A2, spec rule 46). */
export type Place = { in: string; after?: string } | { below: string } | { beside: string }

/** Decision recorded once the owner accepts or rejects a proposal item (rule A1). */
export interface ProposalOutcome {
  state: 'accepted' | 'rejected'
  at: number
  /**
   * T3: the id of the record an accepted `add-text`, `add-image` or `add-frame` created. A later item
   * that refers to its `#name` uses it; once that record is no longer on the board the reference is gone.
   */
  made?: string
}

/**
 * Snapshot of a record's Position field group at the moment the proposal arrived (rules A2, A6).
 * Covers frames, images and texts.
 */
export type PositionSaw =
  | {
      kind: 'frame'
      left: number
      top: number
      width: number
      height: number
    }
  | {
      kind: 'image'
      left: number
      top: number
      angle: number
      scaleX: number
      scaleY: number
      crop?: CropRect
    }
  | {
      kind: 'text'
      left: number
      top: number
      angle: number
      width: number
      height?: number
      minHeight?: number
      fontSize: number
    }

/** Fields shared by every stored proposal item (rule A1). */
export interface ProposalItemBase {
  /** 1-based item index within `Proposal.items`. */
  n: number
  outcome?: ProposalOutcome
  /**
   * Optional snapshot of human-readable names (`nameOf`) for existing board ids referenced by this item,
   * captured by `readDraft` so `statusOf` can still name a target or place reference after it is deleted (A7, A9, A10).
   */
  labels?: Record<string, string>
}

export type AddTextItem = ProposalItemBase &
  ({ words: string; note?: undefined } | { note: string; words?: undefined }) & {
    kind: 'add-text'
    place?: Place
    name?: string
    left?: number
    top?: number
    width?: number
    font?: FontId
    fontName?: string
    fontSize?: number
    color?: string
    align?: 'left' | 'center' | 'right'
    background?: string
    surface?: 'card' | 'bare'
  }

export interface AddImageItem extends ProposalItemBase {
  kind: 'add-image'
  /** The image's id, the value `ImageRecord.assetId` holds; its file in `assets/` is found with `findImageFile`. */
  asset: string
  sourceWidth: number
  sourceHeight: number
  caption?: string
  place?: Place
  name?: string
}

export interface AddVideoItem extends ProposalItemBase {
  kind: 'add-video'
  /** The video's asset id (`VideoRecord.assetId`); its file in `assets/` is found with `findImageFile`. */
  asset: string
  /** Extracted cover image asset id (`VideoRecord.posterAssetId`). */
  posterAsset: string
  /** Up to 8 extracted scrub keyframe asset ids (`VideoRecord.keyframeAssetIds`). */
  keyframeAssets?: string[]
  sourceWidth: number
  sourceHeight: number
  durationSec?: number
  posterTimeSec?: number
  caption?: string
  place?: Place
  name?: string
}

/** What a video file the agent named turned into on the server, or why the server would not take it. */
export type DraftVideo =
  | {
      asset: string
      posterAsset: string
      keyframeAssets?: string[]
      width: number
      height: number
      durationSec?: number
      posterTimeSec?: number
    }
  | { refusal: string }

export interface AddFrameItem extends ProposalItemBase {
  kind: 'add-frame'
  title: string
  width?: number
  height?: number
  left?: number
  top?: number
  fill?: string
  layout?: FrameLayout
  columns?: number
  place?: Place
  name?: string
}

export interface AddWireItem extends ProposalItemBase {
  kind: 'add-wire'
  /** Stored frame id or `#name` of an earlier `add-frame` in the same proposal. */
  from: string
  /** Stored frame id or `#name` of an earlier `add-frame` in the same proposal. */
  to: string
  arrow?: true
}

export interface MoveItem extends ProposalItemBase {
  kind: 'move'
  /** Stored ids of the items or frames to move, in order (P8, A14). */
  items: string[]
  place: Place
  /** Position group of each moved id at the moment the proposal arrived. */
  saw: Record<string, PositionSaw>
}

export type ResizeItem = ProposalItemBase &
  ({ times: number; width?: undefined } | { width: number; times?: undefined }) & {
    kind: 'resize'
    item: string
    saw: PositionSaw
  }

export interface StyleItem extends ProposalItemBase {
  kind: 'style'
  item: string
  target: StyleTarget
  style: StylePatch
  saw: StylePatch
  fontName?: string
}

export interface WordsItem extends ProposalItemBase {
  /** For a note card: the card's own words as Markdown when the agent saw them; `saw` is then the file's (F2). */
  sawCard?: string
  kind: 'words'
  item: string
  /** Proposed Markdown words (A5). */
  words: string
  /** The text's Markdown words when the proposal arrived (or its note file's words). */
  saw: string
}

export interface DeleteItem extends ProposalItemBase {
  kind: 'delete'
  item: string
  /** Whole record as the agent saw it (A2, A6, A7). */
  saw: ObjectRecord
  /** For a note card whose file existed at draft time, the file's words as the agent saw them (A6). */
  sawNoteWords?: string
  /**
   * For a picture: its caption as the agent saw it, which goes with it (F1); `null` when it had none. Absent
   * when the caption was locked: Accept leaves a locked caption behind, so changes to it do not matter.
   */
  sawCaption?: TextRecord | null
}

export interface CaptionItem extends ProposalItemBase {
  kind: 'caption'
  image: string
  words: string
  /** The image's caption words as Markdown when the proposal arrived, or `null` if it had no caption. */
  saw: string | null
}

/** Discriminated union of the stored proposal item kinds (rule A2). */
export type ProposalItem =
  | AddTextItem
  | AddImageItem
  | AddVideoItem
  | AddFrameItem
  | AddWireItem
  | MoveItem
  | ResizeItem
  | StyleItem
  | WordsItem
  | DeleteItem
  | CaptionItem

/** Saved preview views stored alongside a proposal JSON file. */
export interface ProposalPreview {
  overview: true
  close?: true
}

/** Stored proposal file shape (rule A1). */
export interface Proposal {
  /** A proposed inbox placement is exactly one addition. */
  inbox?: string
  literalCapture?: true
  v: 1
  id: string
  board: string
  author: { kind: 'agent'; name: string }
  run: string
  at: number
  reason: string
  base: string
  items: ProposalItem[]
  /** Non-blocking layout/style warnings recorded when the proposal was previewed. */
  warnings?: string[]
  /** Which rendered preview PNG files were saved beside this proposal. */
  preview?: ProposalPreview
  /** The model the agent says it runs on. Shown as given, never checked. */
  model?: string
  /** Yuriful drew these exact changes and its checks refused none. Absent: not known. */
  checks?: { state: 'passed'; at: number }
  /** The proposals of this board this one replaces. Their own files stay as they are (`effective.ts`). */
  supersedes?: string[]
  /** The owner's request this is one alternative for. It neither claims nor answers it. */
  request?: string
  /** The Stash captures its additions place, by row. */
  captures?: ProposalCapture[]
}

/** The Stash capture row `n` places. `literal`: its words are kept as typed, not read as Markdown. */
export interface ProposalCapture {
  n: number
  id: string
  literal?: true
}

/** Live status of one proposal item against a board (rules A7, A8, A9, A26). */
export type ItemStatus =
  | { state: 'pending'; note?: string }
  | { state: 'accepted' | 'rejected' }
  | { state: 'out-of-date'; why: string; yours?: string }

/** An addition taken over from a proposal the draft replaces. Expanded before a draft is read, never stored. */
export interface ReuseChange {
  kind: 'reuse'
  proposal: string
  n: number
  name?: string
  place?: Place
}

/** Shape of one change sent by an agent to `readDraft` before ids are resolved and `saw` is captured (rules A2, A4). */
export type DraftChange =
  | ({
      kind: 'add-text'
      place?: Place
      name?: string
      left?: number
      top?: number
      width?: number
      font?: FontId
      fontSize?: number
      color?: string
      align?: 'left' | 'center' | 'right'
      background?: string
      surface?: 'card' | 'bare'
    } & ({ words: string; note?: undefined } | { note: string; words?: undefined }))
  | { kind: 'add-image'; file: string; caption?: string; place?: Place; name?: string }
  | { kind: 'add-video'; file: string; caption?: string; place?: Place; name?: string }
  | {
      kind: 'add-frame'
      title: string
      width?: number
      height?: number
      left?: number
      top?: number
      fill?: string
      layout?: FrameLayout
      columns?: number
      place?: Place
      name?: string
    }
  | { kind: 'add-wire'; from: string; to: string; arrow?: true }
  | { kind: 'move'; items: string[]; place: Place }
  | ({ kind: 'resize'; item: string } & ({ times: number; width?: undefined } | { width: number; times?: undefined }))
  | { kind: 'style'; item: string; style: StylePatch }
  | { kind: 'words'; item: string; words: string }
  | { kind: 'delete'; item: string }
  | { kind: 'caption'; image: string; words: string }

/** Geometry update computed for a resolved `resize` item. */
export interface ResizePatch {
  width?: number
  height?: number
  minHeight?: number
  fontSize?: number
  scaleX?: number
  scaleY?: number
}

/** One moved target's resolved destination (A14, A18). */
export interface ResolvedMoveTarget {
  id: string
  left: number
  top: number
  /** New frame owner for content records (from `ownerAfterManipulation`); omitted for frames and loose items. */
  frameId?: string
  box: Rect
}

export interface ResolvedItemBase {
  n: number
  /** Fallback note when an addition's place is gone or was rejected (A9). */
  fallbackNote?: string
  /** Earlier proposal item numbers (`n`) this item depends on via `#name` (A26). */
  dependsOn?: number[]
}

export interface ResolvedAddText extends ResolvedItemBase {
  kind: 'add-text'
  record: TextRecord
  box: Rect
}

export interface ResolvedAddImage extends ResolvedItemBase {
  kind: 'add-image'
  record: ImageRecord
  caption?: TextRecord
  box: Rect
}

export interface ResolvedAddVideo extends ResolvedItemBase {
  kind: 'add-video'
  record: VideoRecord
  caption?: TextRecord
  box: Rect
}

export interface ResolvedAddFrame extends ResolvedItemBase {
  kind: 'add-frame'
  record: FrameRecord
  box: Rect
}

export interface ResolvedAddWire extends ResolvedItemBase {
  kind: 'add-wire'
  record: FrameWireRecord
}

export interface ResolvedMove extends ResolvedItemBase {
  kind: 'move'
  moves: ResolvedMoveTarget[]
}

export interface ResolvedResize extends ResolvedItemBase {
  kind: 'resize'
  id: string
  patch: ResizePatch
  /** The layout fitted the card back to its original size. Keep the outline but report no change on Accept. */
  keptSize?: true
  box: Rect
}

export interface ResolvedWords extends ResolvedItemBase {
  kind: 'words'
  id: string
  words: string
  /** The text's box with the new words, measured by the sizer (F5). */
  box?: Rect
}

export interface ResolvedDelete extends ResolvedItemBase {
  kind: 'delete'
  id: string
}

export interface ResolvedCaption extends ResolvedItemBase {
  kind: 'caption'
  imageId: string
  words: string
  /** Minted id for a newly created caption when the image has none yet. */
  newCaptionId?: string
  captionBox?: Rect
}

/** Output of `resolveItems`: what the layer draws (rules A9, A12–A18, A20, A24, A26, T12). */
export type ResolvedItem =
  | ResolvedAddText
  | ResolvedAddImage
  | ResolvedAddVideo
  | ResolvedAddFrame
  | ResolvedAddWire
  | ResolvedMove
  | ResolvedResize
  | (ResolvedItemBase & { kind: 'style'; id: string; box: Rect })
  | ResolvedWords
  | ResolvedDelete
  | ResolvedCaption
