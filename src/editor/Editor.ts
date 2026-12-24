import { ImportedFonts } from './importedFonts.ts'
import { ActiveSelection, Point as FabricPoint, controlsUtils } from 'fabric'
import type { FabricObject, TPointerEvent, Transform, TransformActionHandler } from 'fabric'
import { boardAppearance, boardStyle, DEFAULT_BOARD_STYLE, normalizePresetName, sameBoardStyle } from '../model/appearance.ts'
import type { BoardAppearance, BoardStyle } from '../model/appearance.ts'
import { captionImageBounds, captionPlacement, followsDrag } from '../model/captions.ts'
import { captionWillDetach } from '../model/feedback.ts'
import { storedSnapSide } from '../model/captionSnap.ts'
import {
  DEFAULT_VIEWPORT,
  isMediaRecord,
  type MediaRecord,
  MIN_FONT_SIZE,
  clamp,
  normalizeFrameName,
  normalizeTitle,
  referencedAssetIds,
  round,
  roundPositive,
  sceneEqual,
  captionBackground,
  frameFill,
  valuesEqual,
} from '../model/doc.ts'
import {
  DEFAULT_FRAME_SCREEN,
  MIN_FRAME_SIZE,
  allowedScaleFactor,
  containsPoint,
  membersToRelease,
  minFrameSide,
  nextFrameName,
  ownerAfterManipulation,
  rectFromDrag,
} from '../model/frames.ts'
import type { Box } from '../model/frames.ts'
import { LAYOUT_GAP, LAYOUT_PAD, columnWidth, dropAt, shownColumns, spanFromWidth } from '../model/frameLayout.ts'
import type { Dragged, FrameLayout } from '../model/frameLayout.ts'
import { dropMovesNothing, orderAfterDrop } from '../model/frameLayoutDrop.ts'
import { readingOrderOf } from '../model/reading/order.ts'
import { DEFAULT_COLUMNS, FrameArranger, MAX_COLUMNS, MIN_COLUMNS, arrangedLayout, arrangedLayoutOf, layoutFrameOf, showsAllColumns, takesSpan } from './frameArrange.ts'
import type { ArrangedLayout, LayoutPreview, Standing } from './frameArrange.ts'
import { FRAME_EDGES, cardNameOf, draftWireCurve, edgeAnchor, hitFramePort, hitWire, nearestEdge, portPosition, pruneWires, sameWireEndpoints, wireCurve, wiresWithout } from '../model/wires.ts'
import { collectFrameDestinations } from '../model/frameDestinations.ts'
import type { FrameDestination } from '../model/frameDestinations.ts'
import { frameTourPath } from '../model/frameTour.ts'
import {
  croppedPlacement,
  dragCropRect,
  fillRecord,
  fitRecord,
  replaceRecord,
  hitCropHandle,
  isWholeImage,
  storedCrop,
  minCropSide,
  sceneToSource,
  uncroppedPlacement,
} from '../model/crop.ts'
import type { CropHit, CropRect, Placement } from '../model/crop.ts'
import { clipRegion, freshPinId, isPinRegion, pinWordsOf } from '../model/imagePins.ts'
import { History } from '../model/history.ts'
import { layoutOffsets } from '../model/layout.ts'
import type { Layout } from '../model/layout.ts'
import type { Mark, MarkState, TextAlign } from '../model/richText.ts'
import type { BlockKind } from './textRules.ts'
export type { BlockKind } from './textRules.ts'
import { isBlankTextDoc, isWebUrl, keepLinks } from '../model/textDoc.ts'
import type { RichField } from '../model/textDoc.ts'
import { paperPad } from '../model/paper.ts'
import { canReorderLayered, reorderLayered } from '../model/layers.ts'
import type { LayerDropSide, LayerOp } from '../model/layers.ts'
import { DEFAULT_TITLE, DOC_VERSION, VIDEO_IDB_MAX_BYTES, VIDEO_VAULT_MAX_BYTES } from '../model/types.ts'
import type { BoardDoc, FontId, FrameEdge, FrameRecord, FrameWireRecord, ImagePin, ImageRecord, ObjectRecord, SaveState, Scene, StoredAsset, TextRecord, Viewport } from '../model/types.ts'
import type { SizeMeasure } from '../model/sizes.ts'
import { stampItemCodes } from '../model/itemCodes.ts'
import type { CanvasPrefs } from '../model/prefs.ts'
import type { InboxItem } from '../model/inbox.ts'
import { captureCardId, captureMarkdown } from '../model/inboxPlacement.ts'
import { newCaption } from '../model/proposals/shared.ts'
import { fitImageScale, fitViewport, revealViewport, screenToScene, zoomAround } from '../model/viewport.ts'
import type { ClearPart, Point, Rect, Size } from '../model/viewport.ts'
import { pastedImageName } from '../model/vaultNames.ts'
import { Autosaver } from '../persistence/autosave.ts'
import type { AutosaverOptions } from '../persistence/autosave.ts'
import { SETTLE_ON_LEAVE, settleFocusedField } from './settleOnLeave.ts'
import { ABSENT, ALREADY_DECIDED, BoardConflictError, SUPERSEDED, VaultUnreachableError } from '../persistence/boardStore.ts'
import type { BoardStore, LoadedBoard } from '../persistence/boardStore.ts'
import { describeLoadFailure, hydrateBoard } from '../persistence/hydrate.ts'
import type { BoardOpening, CopyOffer } from '../persistence/firstCopy.ts'
import { canvasPrefs } from '../persistence/prefsStore.ts'
import { isConfirmKey, isEditableTarget, isPanHoldKey, resolveShortcut } from '../input/shortcuts.ts'
import type { ShortcutAction } from '../input/shortcuts.ts'
import type { ProbedVideo } from './videoMedia.ts'
import { capturePosterAt, frameAsset, isSupportedMediaFile, isVideoFile, probeAndExtractVideo } from './videoMedia.ts'
import './video.css'
import { VideoDecoderPool } from './videoPool.ts'
import type { VideoPlaybackSnapshot } from './videoPool.ts'
import { AssetCache, isImageFile, readImageFile } from './assets.ts'
import { BOARD_CLIPBOARD_TYPE, decodeBoardClipboard, encodeBoardClipboard } from './boardClipboard.ts'
import { CROP_HIT_TOLERANCE, cropCursor, cropOverlay, drawCropOverlay } from './cropLayer.ts'
import type { CaptionSnapPreview } from './captionSnapLayer.ts'
import { DomScene } from './domScene.ts'
import { EdgePan } from './edgePan.ts'
import { PreviewCapture } from './previewCapture.ts'
import { canvasToWebpBlob, decodeRegionImages, drawItemLabels, frameBitmapSize, regionBitmapSize, renderFrameToCanvas, renderSceneRegionToCanvas } from './renderFrameBitmap.ts'
import { createPhoneBoard } from './phoneBoard.ts'
import { noteOnComputer } from './noteOnComputer.ts'
import { onlyDecided } from './onlyDecided.ts'
import { ViewerSaver } from './viewerSaver.ts'
import { LabelOverlay, boxOf, sceneCorners } from './labelOverlay.ts'
import { pictureRegion } from '../persistence/liveClient.ts'
import type { LivePicture, LiveView, RegionItem } from '../persistence/liveClient.ts'
import { CANVAS_OWNER, WheelLatch, boxHolds, pickWheelOwner } from './wheelGesture.ts'
import type { WheelOwner } from './wheelGesture.ts'
import { FeedbackLayer } from './feedbackLayer.ts'
import { FrameCanvas } from './FrameCanvas.ts'
import { frameOverlay, hitsFrameOverlay } from './frameLayer.ts'
import { DEFAULT_WIRE_PALETTE, drawFrameWires, drawWireControls } from './wireLayer.ts'
import type { DrawnDraftWire, DrawnPortFrame, DrawnWire, WirePalette } from './wireLayer.ts'
import { frameColorsFor, isDarkHexColor } from '../model/studioThemes.ts'
import type { StudioTheme } from '../model/studioThemes.ts'
import type { AssetSource } from './assets.ts'
import { EMPTY_LAYERS, computeLayers } from './layerList.ts'
import type { LayerItem } from './layerList.ts'
import {
  ACCENT,
  captionOf,
  captionSideOf,
  centerOf,
  createFrameProxy,
  createProxy,
  frameColumnsOf,
  frameFillOf,
  frameLayoutOf,
  frameNameOf,
  frameRowSizeOf,
  hasResidualScale,
  idOf,
  hasImagePins,
  imagePinsOf,
  imageSizeOf,
  isFrame,
  isImage,
  isMedia,
  isVideo,
  setVideoData,
  videoDataOf,
  type VideoData,
  isLocked,
  isTile,
  itemColumnOf,
  layoutHandlesOf,
  newId,
  ownerOf,
  setCaption,
  setFrameColumns,
  setFrameFill,
  setFrameLayout,
  setFrameName,
  setFrameRowSize,
  setItemLayout,
  setLayoutHandles,
  setImageCrop,
  setImageElement,
  setImagePins,
  setLocked,
  setOwner,
  shownCropOf,
  setTextData,
  setTile,
  textDataFrom,
  spanOf,
  textDataOf,
  toFrameRecord,
  toRecord,
} from './objects.ts'
import type { CardMeasurer, LayoutWrap } from './sceneLayer.ts'
import { DomTextAdapter } from './textAdapter.ts'
import type { TextAdapter, TextHost } from './textAdapter.ts'
import { NoteSync, blocksOfText, contentOfBlocks, markdownOfBlocks, noteBaseName, noteNameRefusal, noteRefusalSentence, noteStem, withBlocks } from './noteSync.ts'
import type { NoteCard } from './noteSync.ts'
import { NoteBadgeOverlay } from './noteBadges.ts'
import { extraNoteCards, noteDocToBlocks, readNoteMarkdown, sanitizeNoteName, suggestNoteName } from '../model/notes/index.ts'
import { foldCase, imageFileName } from '../model/vaultNames.ts'
import { followWikiCard, followWikiLinks, frameRenames, noteRename, wikiBoard, type WikiBoard } from '../model/wikiIndex.ts'
import type { WikiRename, WikiTarget } from '../model/wikiLinks.ts'
import { wikiTargetAt } from './wikiHit.ts'
import type { BoardState } from '../model/ops.ts'
import type { LiveBoardMessage, LiveNoteMessage, NoteListAnswer, ProposalOutcomeEntry } from '../persistence/vaultApi.ts'
import { NOTHING_DECIDED, NO_PROPOSALS, PendingProposals } from './pendingProposals.ts'
import type { AcceptPlan, Decided, PendingProposal } from './pendingProposals.ts'
import { framesAfter, PendingLayer, rowBox } from './pendingLayer.ts'
export type { Decided, PendingProposal, PendingRow } from './pendingProposals.ts'

/** A preview keeps the same temporary ids through the final comparison with Accept. */
export interface ProposalVersion {
  id: string
  base: BoardState
  ids: readonly string[]
  plan: AcceptPlan
}

export type Tool = 'select' | 'hand' | 'text' | 'frame' | 'wire'
export type { VideoPlaybackSnapshot } from './videoPool.ts'
export type { LayerItem } from './layerList.ts'

export interface WireInfo {
  id: string
  fromFrameId: string
  fromFrameName: string
  fromEdge: FrameEdge
  toFrameId: string
  toFrameName: string
  toEdge: FrameEdge
  arrow: boolean
}

export interface FrameWireSummary {
  id: string
  direction: 'out' | 'in'
  otherFrameId: string
  otherFrameName: string
  arrow: boolean
}

export interface VideoSelectionInfo {
  id: string
  assetId: string
  name: string
  durationSec?: number
  sourceWidth?: number
  sourceHeight?: number
  loop: boolean
  muted: boolean
  trimStartSec?: number
  trimEndSec?: number
  posterTimeSec?: number
  hasPoster: boolean
}

export interface VideoOverlayBox {
  kind?: 'video' | 'animated'
  id: string
  left: number
  top: number
  width: number
  height: number
  durationSec?: number
  trimStartSec?: number
  trimEndSec?: number
  label?: string
  playing?: boolean
  locked: boolean
}

export interface SelectionInfo {
  video?: VideoSelectionInfo
  animatedImage?: { id: string; playing: boolean; label: string }
  kind: 'image' | 'video' | 'text' | 'frame' | 'wire' | 'multiple'
  count: number
  /** Only for a single text object. */
  fontSize: number | null
  /** Only for a single frame. */
  frameName: string | null
  frameFill?: string
  /**
   * Only for a single frame: how many objects it owns. Ownership is not the same as
   * "what sits inside": an object the frame was moved over or drawn round is not owned.
   */
  memberCount: number | null
  /**
   * The selection is one locked object or frame (selected from the layer list). A selection
   * that contains a locked item contains nothing else. Nothing edits it: every `layer` flag
   * is false, and delete, font size, rename and "Select with contents" do nothing.
   */
  locked: boolean
  layer: Record<LayerOp, boolean>
  /** Multi-selection only: which axes have enough room to space its displayed boxes. */
  layout: { spaceX: boolean; spaceY: boolean } | null
  /**
   * Only for a single image: whether it is cropped, and whether Fit and Fill would change
   * anything (both false while it is locked or being cropped).
   */
  image: { cropped: boolean; canFit: boolean; canFill: boolean } | null
  caption: { edit: 'add' | 'edit' | null; canEdit: boolean; attached: boolean; canDetach: boolean; canMake: boolean; canStyle: boolean; background?: string }
  /** Only for a single text: whether it has a fixed height (its words scroll inside it) or grows with its words. */
  textHeight: 'fixed' | 'auto' | null
  /** Only for a single text: whether it sits on paper. */
  textPaper: boolean | null
  /** Only for a single text: what the formatting controls show. */
  text: TextFormatInfo | null
  /** The block controls of the one selected text (see `TextBlockInfo`), or null. */
  textBlocks: TextBlockInfo | null
  /**
   * The Link controls for the one selected text: the frames linked from the characters concerned
   * (editing: the range, or the link the caret is inside; otherwise the whole box), in reading order,
   * each once, and whether Link to frame… applies (a character outside a code block, or a caret
   * inside a link). Null for anything else.
   */
  textLinks: { links: string[]; canLink: boolean } | null
  /** Only for a single selected visual frame wire. */
  wire: WireInfo | null
  /** Only for a single selected frame: visual wires attached to it. */
  frameWires: readonly FrameWireSummary[] | null
  /** Only for a single selected frame: its layout control and Columns stepper (rules Y19, Z3, L3, Y41). */
  frameLayout: FrameLayoutInfo | null
  /** Slice 5: the note of the one selected text, on a board kept in a folder; null otherwise. */
  note: NoteSelectionInfo | null
}

/** What the layout control of the one selected frame shows. */
export interface FrameLayoutInfo {
  /** The stored layout; null for a freeform frame. */
  layout: FrameLayout | null
  /** The number of columns set (Y41: the number set, not the number showing). */
  columns: number
  /** The − can lower it (M6). */
  canFewer: boolean
  /** The + can raise it: below the most, and one more column would show (L3). */
  canMore: boolean
  /** A Rows frame only: the row size set (R2), Medium when the frame stores none. */
  rowSize?: RowSizeChoice
}

/** The Small, Medium and Large choice of a Rows frame (rule R2). */
export type RowSizeChoice = 'small' | 'medium' | 'large'

/** What the selection panel shows of notes for the one selected text (N16, N19, N20). */
export interface NoteSelectionInfo {
  /** The note the card shows (a path under `notes/`); null for a text that is not a note. */
  path: string | null
  /** Rule 69: the file is not there; the card is read-only. */
  missing: boolean
  /** A copy whose file is being made (T6). */
  pending: boolean
  /** Rule 67: changed outside, with the words before and after, and when. */
  outside: { before: string; after: string; at: number } | null
  /** Create Markdown note applies: an unlocked text that is not a note or a caption, on an editable board. */
  canTurnInto: boolean
  /** The note's controls apply (the board is editable and the card unlocked). */
  canChange: boolean
  /** Rule 67: the before/after view of the outside change is open (its badge on the canvas opens it too). */
  diffOpen: boolean
}

/**
 * The formatting of the one selected text, as the controls show it. While the text is being
 * edited, marks and heading describe the selected range (or, with only a caret, what the
 * next typed character gets, pending choices included); otherwise the whole box.
 */
export interface TextFormatInfo {
  editing: boolean
  font: FontId | 'mixed'
  align: TextAlign
  /** `#rrggbb`; the default ink when the text has no colour of its own. */
  color: string
  marks: Record<Mark, MarkState>
  /** Heading level (0: body text) of every line concerned, or 'mixed'. */
  heading: number | 'mixed'
  /** Bold is the headings' own here and cannot be changed (every character concerned is on a heading line). */
  boldFromHeading: boolean
}

/**
 * What the block controls show for the one selected text, beside `TextFormatInfo`: inline code over
 * the characters concerned, and each kind of block over the lines concerned (a line is in a list
 * when its nearest list is of that kind). While editing, the selected range or the caret's line and
 * next character; otherwise the whole box.
 */
export interface TextBlockInfo {
  code: MarkState
  blocks: Record<BlockKind, MarkState>
}

export interface Notice {
  id: number
  kind: 'error' | 'info'
  message: string
  /** T7: the line offers Undo (the step it tells of is the last one). */
  undo?: boolean
}

export interface FrameTourSession {
  frames: readonly FrameDestination[]
  renderFrame(id: string, signal: AbortSignal): Promise<string>
}

export interface EditorState {
  ready: boolean
  agentBoard: boolean
  directEdits: boolean
  directEditsBusy: boolean
  /** True while an external agent direct edit or rename is being fetched and prepared for display. */
  syncingExternal: boolean
  /**
   * Non-null when the board is shown read-only (it could not be loaded in full, so
   * nothing may be edited or saved). Holds the user-visible reason.
   */
  readOnly: string | null
  /** The read-only state is one that reloading gets out of (another tab changed the board). */
  reloadSuggested: boolean
  tool: Tool
  /** Hand tool is in effect (selected, or Space held). */
  handActive: boolean
  editingText: boolean
  /** Crop mode is open on the selected image (see `startCrop`). */
  cropping: boolean
  /** A pointer gesture on the canvas is held or being settled: commands and decisions wait (A22, A39). */
  gesturing: boolean
  videoOverlay: VideoOverlayBox | null
  selection: SelectionInfo | null
  viewport: Viewport
  canvasSize: Size
  jumpReturns: boolean
  frameDestinations: readonly FrameDestination[]
  objectCount: number
  /**
   * Everything on the board in stacking order, front-most first: content front to back,
   * then frames front to back. Derived from the canvas; selecting from it changes nothing on the board.
   */
  layers: readonly LayerItem[]
  canUndo: boolean
  canRedo: boolean
  save: SaveState
  title: string
  appearance: BoardAppearance
  notice: Notice | null
  /**
   * The strip that offers this browser's board to a folder with none (agent canvas Slice 2 plan, 2f):
   * its sentence, and whether the copy is running (the board cannot be edited meanwhile, rule O5).
   */
  copyOffer: { message: string; copying: boolean } | null
  /** Slice 5: the board is kept in a folder, which has notes. */
  notes: boolean
  /** The note picker that is open: Insert existing note… (`place`) or Choose file… for a missing note (`relink`). */
  notePicker: 'place' | 'relink' | null
}

/** Nothing on the board may be changed: it is read-only, the offered copy is running (rule O5), or an external live update is loading. */
export const boardLocked = (state: EditorState): boolean => state.readOnly !== null || state.copyOffer?.copying === true || state.syncingExternal

/**
 * A22, A39: a proposal can be decided: the board has loaded, can be changed, and no gesture or crop is open. The
 * proposals panel's Accept and Reject buttons are off otherwise; `Editor.acceptProposal` and `rejectProposal` hold the same guard.
 */
export const canDecideIn = (state: EditorState): boolean => state.ready && !boardLocked(state) && !state.gesturing && !state.cropping

/**
 * One pointer gesture on the canvas, from press to settlement. While it exists the
 * board is "busy": saves see `base` (the scene before the gesture), commands and
 * shortcuts are inert, and Esc or a window blur restores `base`.
 */
interface Gesture {
  /** Fresh per gesture, so a queued settlement can tell that it has been cancelled or replaced. */
  id: number
  kind: 'draft' | 'transform' | 'wire' | 'settling'
  base: Scene
  /** A press on an object: Fabric's own transform record, which identifies the gesture in Fabric's events. */
  transform?: Transform
  /** The preview visible when the actual primary release arrived. */
  captionSnap?: CaptionSnapPreview
  /** A drag: the unselected members and captions that follow it. */
  carry?: Carry
  /** A transform: every layout frame as it stood when it began (rule L1). */
  standing?: Map<string, Standing>
  /** A transform's release, in scene coordinates: where a drop lands (rules Y23, Y26). */
  release?: Point
  /** A side handle held on a card of a Masonry or Grid frame (rules H1 to H7). */
  span?: SpanPull
  /**
   * A layout preview drawn during this gesture (rules H3, D2, D6): what it shows (`key`, empty when the
   * frames are drawn as they stood), the frames it changed and the cards it holds (never moved by it).
   */
  preview?: { key: string; frames: ReadonlySet<string>; held: ReadonlySet<string> }
  /**
   * The Frame tool, or the Text tool (`tool: 'text'`): the rectangle being drawn, in scene
   * coordinates.
   */
  draft?: { start: Point; end: Point; tool?: 'text' }
  /** A visual wire being dragged from a frame's edge to another frame, or from a card's edge to another card (X3). */
  wire?: {
    fromFrameId: string
    fromEdge: FrameEdge
    start: Point
    pointer: Point
    dragged: boolean
    target: { frameId: string; edge: FrameEdge } | null
    end: () => void
  }
}

/**
 * A side handle held on one card of a Masonry or Grid frame showing two columns or more (rules H1 to H7).
 * The handle only reports the pointer; the frame is drawn as letting go would leave it (H3).
 */
interface SpanPull {
  card: FabricObject
  id: string
  frameId: string
  corner: 'ml' | 'mr'
  /** The left and right edges of the card's place when the pull began (rule H2). */
  left: number
  right: number
  /** The frame's column width (rule Y15). */
  columnWidth: number
  /** The span the card has. */
  span: 1 | 2
  /** In masonry showing all its columns: how many, and the left one the card takes (rule H4). Null in a grid and in masonry too narrow (H5). */
  columns: { count: number; left: number } | null
  /** What letting go now would change (the span, and in masonry the column), as last drawn; null for nothing (rules H3, H6). */
  change: { span?: 2; column?: number } | null
}

/** No ids. */
const NO_IDS: ReadonlySet<string> = new Set()

/** What a layout preview shows, as a string: two previews that draw the same thing are equal. */
function previewKey(p: LayoutPreview): string {
  const byKey = <T>(entries: Iterable<[string, T]>) => [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return JSON.stringify([[...p.frames].sort(), byKey(p.cards ?? []), [...(p.held ?? [])].sort(), [...(p.detached ?? [])].sort(), byKey(p.order ?? [])])
}

/**
 * Followers of a drag: unselected members of moved frames and captions of moved images.
 * They follow moves only, exactly once, by the same delta.
 */
interface Carry {
  /** Where the dragged target started. */
  left: number
  top: number
  followers: Array<{ obj: FabricObject; left: number; top: number }>
}

/**
 * Crop mode on one image. While it is open the WHOLE original is shown in place (the kept
 * pixels do not move) with the crop rectangle drawn over it, so the canvas temporarily
 * holds an un-cropped image: saves see `base`, nothing is committed, and every command
 * applies the crop first (see `finishEditing`).
 */
interface CropSession {
  /** The scene before the crop opened: what saves see, and what cancelling restores. */
  base: Scene
  target: FabricObject
  /** The image's own Fabric state before the crop opened, restored exactly when nothing changes. */
  before: { left: number; top: number; cropX: number; cropY: number; width: number; height: number; hasControls: boolean; hasBorders: boolean }
  /** The original's size in source pixels. */
  size: Size
  /** Where the whole original lies on the board while cropping (fixed for the session). */
  full: Placement
  /** The crop when the session began (the whole image when there was none). */
  start: CropRect
  /** The crop rectangle as it is now, in source pixels. */
  rect: CropRect
  /** A handle or the box being dragged with the primary button. */
  drag: { startRect: CropRect; end: () => void } | null
}

/** A decoded replacement picture for one image, chosen (by id) when Replace image was pressed. */
interface ReplaceJob {
  targetId: string
  assetId: string
  size: Size
  /** The order in which `replaceImageFile` was called (per editor): the latest request for a target wins. */
  seq: number
}

/** The folder store can wait for decoding before moving the address and save base. */
type EditingStore = BoardStore

/** How the editor is built: `measurer` sizes text cards (tests inject one; jsdom lays nothing out). */
export interface EditorOptions {
  probeVideo?: (file: File) => Promise<ProbedVideo>
  measurer?: CardMeasurer
  /**
   * The rich text fields this build edits (default `EDITABLE_RICH_FIELDS`, every one). A test passes a
   * smaller set to stand for a build that does not know a field yet: a board using it opens read-only.
   */
  editableRichFields?: ReadonlySet<RichField>
  /**
   * The vault folder's own name when the board is kept in a vault (agent canvas, Slice 2), for the
   * words that say where a save goes. Absent with the browser's own store.
   */
  place?: string
  /**
   * Viewer mode, for the phone view ("Phone view" in docs/expected-behavior.md): the board is drawn and
   * followed, and nobody can change it. The canvas takes no input, nothing is written by opening, looking or
   * leaving, and the one save there is belongs to an accepted proposal. Absent: the editor.
   */
  viewer?: true
}

/** What the phone view says when an accepted proposal is not, or not surely, in the folder (D3). */
export const NOT_REACHED = 'Can’t reach the computer, so this may not be saved. Try again when it’s back.'
export const CHANGED_MEANWHILE = 'The board changed meanwhile, so nothing was saved. Look again.'

/** Stands for a newer board nobody told of: the folder is asked whether there is one. */
const UNTOLD: LiveBoardMessage = { type: 'board-changed', boardId: '', boardFile: '' }

/** A phone's Accept that did nothing at all, and why. */
const refused = (why: string): Decided => ({ applied: [], notApplied: [{ n: 0, why }] })

/** Viewer mode names a frame over its corner only once it is this wide on the screen, in CSS pixels. */
const VIEWER_LABELS_FROM = 200

/**
 * Test support, in development builds only: the browser and unit tests written before paper set this
 * in the page's storage so that a new text box is bare, as it was when they were written (their
 * sizes and positions are those of a bare box). A production build never reads it.
 */
export const BARE_NEW_TEXT_KEY = 'yuriful:test:bare-new-text'

/** What a new text box made with the Text tool (or Add text) sits on: paper (Owner Decision 10), unless a test from before paper asks otherwise. */
function newTextSurface(): 'card' | undefined {
  if (import.meta.env.DEV) {
    try {
      if (globalThis.localStorage?.getItem(BARE_NEW_TEXT_KEY) === '1') return undefined
    } catch {
      /* no storage: paper */
    }
  }
  return 'card'
}

/** Bounds for direct external plain-text paste onto the canvas (single card). */
export const MAX_EXTERNAL_PASTE_CHARS = 50_000
export const MAX_EXTERNAL_PASTE_LINES = 2_000

function countLines(text: string): number {
  let lines = 1
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) lines++
  return lines
}

/**
 * Extracts supported media files from a native paste event without duplicating files when
 * browsers expose the same file(s) in both `clipboardData.files` and `clipboardData.items`.
 */
function clipboardMediaFiles(data: DataTransfer): File[] {
  if (data.files?.length) {
    const fromFiles = Array.from(data.files).filter(isSupportedMediaFile)
    if (fromFiles.length > 0) return fromFiles
  }
  const fromItems: File[] = []
  if (data.items?.length) {
    for (let i = 0; i < data.items.length; i++) {
      const item = data.items[i]
      if (item?.kind !== 'file') continue
      const file = item.getAsFile()
      if (file && isSupportedMediaFile(file)) fromItems.push(file)
    }
  }
  return fromItems
}

/** A Frame- or Text-tool press that moves less than this many screen pixels is a click (default-sized frame or text). */
const DRAFT_CLICK_SLOP = 4
/** One end a wire can have, in viewport pixels: a frame (with its label) or a card (X3). */
interface WireEnd {
  kind: 'frame' | 'card'
  outline: Box
  label?: Box
}

/** Where a wire's end lands: the frame or card `frameId`, at `edge`; `port` when on a connector dot. */
interface WireTarget {
  frameId: string
  edge: FrameEdge
  kind: WireEnd['kind']
  port: boolean
  /** A frame hit only by the inside of its outline. */
  interior?: true
}

/** Minimum screen-pixel drag distance required before a wire gesture snaps or commits (prevents bare clicks on overlapping frames from creating wires). */
const WIRE_DRAG_SLOP = 6
/** A Ctrl/Cmd+press on a link in the edited text that moves more than this many screen pixels, at any time before its release, follows nothing. */
const LINK_CLICK_SLOP = 3
/** A Text-tool drag narrower than this many font sizes is no usable width: it gives the default box, as a click does. */
const MIN_TEXT_DRAG_EMS = 2
const NO_FRAMES: ReadonlySet<string> = new Set()
/** Scene units between a frame and its empty copy, and between the copy and a frame it steps past. */
const EMPTY_COPY_GAP = 40
/** The name Duplicate gives a frame's copy. */
const copyName = (name: string): string => normalizeFrameName(name.slice(0, 75) + ' copy')

const ZOOM_STEP = 1.25
const MIN_SELECTION_FONT = MIN_FONT_SIZE
const ZOOM_ACTIONS: ReadonlySet<ShortcutAction> = new Set(['zoom-in', 'zoom-out', 'zoom-fit', 'zoom-reset'])
const EMPTY_SCENE: Scene = { frames: [], objects: [] }

/** Bit of `MouseEvent.buttons` for a `MouseEvent.button` (the two number the middle and right buttons differently). */
const buttonMask = (button: number): number => (button === 0 ? 1 : button === 1 ? 4 : button === 2 ? 2 : 0)

/** Mouse events carry a button; touch events do not and count as the primary button. */
const isPrimary = (e: Event): boolean => {
  const button = (e as MouseEvent).button
  return button === undefined || button === 0
}

const suppressesSnap = (e: Event) => e instanceof MouseEvent && (e.ctrlKey || e.metaKey)

/** Each layout frame's reach as it stood, by id (rule Y13), for the live ownership highlight. */
const reachesOf = (standing: ReadonlyMap<string, Standing> | undefined): ReadonlyMap<string, Box> =>
  new Map([...(standing ?? new Map<string, Standing>()).values()].map((s) => [s.frameId, s.reach]))

interface StagedImport {
  records: MediaRecord[]
  fromPaste: boolean
  selectionEpoch: number
  /** Where the files arrived, in scene coordinates, when they arrived at a point (rule Y43). */
  point?: Point
}

/**
 * Owns the Fabric canvas, history, assets and autosave. React never touches
 * Fabric objects: it renders `getState()` snapshots and calls the methods here.
 * Fabric is the live source of truth for objects; history stores serialized
 * snapshots (see model/) and restores them by rebuilding objects.
 *
 * Fabric event callbacks only record facts and queue one settlement. Nothing that
 * changes selection, objects or history runs inside a Fabric callback: settlement
 * runs in a microtask, after Fabric's own mouse-up handling has returned.
 */
export class Editor {
  private readonly canvas: FrameCanvas
  private readonly canvasEl: HTMLCanvasElement
  private readonly history = new History<Scene>(EMPTY_SCENE, { equals: sceneEqual })
  private readonly feedback: FeedbackLayer
  private readonly autosaver: Autosaver
  /** Viewer mode's saver (the same one as `autosaver`); null in the editor. Everything viewer mode does differently asks this. */
  private readonly viewer: ViewerSaver | null
  /** Rule L7: the frame pictures drawn after each save, on a store that keeps them (a vault). */
  private readonly previews: PreviewCapture | null
  private readonly listeners = new Set<() => void>()
  private readonly cleanups: Array<() => void> = []
  private state: EditorState
  private externalSync: Promise<void> | null = null
  private pendingExternal: LiveBoardMessage | null = null
  private deferredExternal: LiveBoardMessage | null = null
  private directEditsVersion = 0
  private jumpReturn: Viewport | null = null
  private destinationScene: Scene | null = null
  private layerPressActive = false
  private pendingImageDecodes = 0
  private applying = false
  private spaceHeld = false
  private disposed = false
  private noticeTimer: ReturnType<typeof setTimeout> | null = null
  private noticeSeq = 0
  /** The copy the strip offers (2f), until it is made, closed, or the board is first edited. */
  private offer: CopyOffer | null = null
  private gestureNow: Gesture | null = null
  /** The pointer gesture in progress; its start and end are told in the state (`gesturing`, A39). */
  private get gesture(): Gesture | null {
    return this.gestureNow
  }
  private set gesture(g: Gesture | null) {
    const was = this.gestureNow !== null
    this.gestureNow = g
    if (was !== (g !== null)) this.setState({ gesturing: g !== null })
  }
  private gestureSeq = 0
  /** Image batches that finished decoding while a gesture (or, for paste, a newer edit or crop) was in progress. */
  private stagedImports: StagedImport[] = []
  /** Incremented whenever the user changes selection or enters an edit/crop, so a delayed paste never hijacks a newer selection. */
  private selectionEpoch = 0
  private lastSelectedWireId: string | null = null
  /** Replacement pictures that finished decoding while a gesture was in progress (applied in request order). */
  private stagedReplacements: ReplaceJob[] = []
  /** Numbers each `replaceImageFile` call, in the order they were made. */
  private replaceSeq = 0
  /**
   * Per image id, the request number of the replacement last applied to it. Kept for the
   * session (ids are never reused, so an entry for an image that is gone is harmless).
   */
  private readonly replaceApplied = new Map<string, number>()
  /** A primary-button press has been passed through to Fabric and not yet released. */
  private primaryDown = false
  private pan: { button: number; end: () => void } | null = null
  private crop: CropSession | null = null
  private readonly editableRichFields: ReadonlySet<RichField> | undefined
  /** Where the board is kept, for the words on screen: the vault folder's name, or undefined for this browser. */
  readonly place: string | undefined
  /** Rule 12a: images pasted as `image.png`, named after where they land when they are added. */
  private readonly unnamedPastes = new Set<string>()
  /** Who the wheel gesture in progress belongs to: the board, or the fixed-height text it started on (plan Section 4). */
  private readonly wheel = new WheelLatch()
  /** The last press on the canvas applied a crop (so the double-click it may begin does not reopen one). */
  private pressAppliedCrop = false
  /** The last mouse position (client pixels) while it was over the board, or null: where a paste lands. */
  private pointer: { x: number; y: number } | null = null
  /** The last key pressed is still held and repeating (a paste it triggers adds nothing). */
  private keyRepeating = false
  /** The press that began the current double-click followed a press that applied a crop. */
  private dblClickAfterCrop = false
  /** A click just followed a link (rule K4): the next press, if it is that click's second (`detail` 2), and its double-click are swallowed. Cleared by the next press. */
  private pressFollowedLink = false
  /** The press being swallowed is the second click after a follow: its `dblclick` is swallowed too. Set by every press. */
  private dblClickAfterLink = false
  /** A Ctrl/Cmd+press on linked words in the edited text (rule K3), followed by its own release if the pointer did not move. Cleared by that release, a move past the slop, the next press and a window blur. */
  private editLinkPress: { frame: string; x: number; y: number } | null = null
  /** Everything the editor does with text (see `textAdapter.ts`). */
  private readonly text: TextAdapter
  /** Slice 5: note cards and their files, on a board kept in a folder; null on the browser's own storage. */
  private readonly notes: NoteSync | null
  private readonly noteBadges: NoteBadgeOverlay
  /** A delete or cut is being recorded: a note it takes the last card of goes to the bin with a line saying so (T7). */
  private deleting = false
  /** What draws the board: the scene layer under the canvas, kept in step with the canvas's proxies. */
  readonly importedFonts?: ImportedFonts
  private readonly scene: DomScene
  /** Keeps layout frames arranged (rule Y20). */
  private readonly arranger: FrameArranger
  /** Rule Y47: a new text that joins a layout frame when its first edit ends with words in it, and the point it was pressed at. */
  private joining: { obj: FabricObject; frameId: string; point?: Point } | null = null
  /** Visual curved wires connecting frame edges (source of truth for snapshot/history/drawing). */
  private wires: FrameWireRecord[] = []
  /**
   * The label code of each frame and item by id (rules L2 and L3 of the Slice 6 plan): those of the
   * board loaded and of every save since. Kept beside the canvas, never in a history step, and laid
   * on the board the saver is handed, so an item keeps its code across undo and redo, even
   * one brought back after a save without it. A copy has a new id and so no code until it is saved.
   */
  private codes = new Map<string, string>()
  /** Rule L10: the label codes drawn over the canvas while "Show labels" is on. */
  private readonly labels: LabelOverlay
  private labelsShown: boolean
  /** Currently selected visual wire, mutually exclusive with Fabric object selection. */
  private selectedWireId: string | null = null
  private hoveredWireId: string | null = null
  private hoveredPort: { frameId: string; edge: FrameEdge } | null = null
  private readonly videoPool = new VideoDecoderPool()
  private readonly probeVideo: NonNullable<EditorOptions['probeVideo']>
  private readonly videoLifetime = new AbortController()
  private hoveredVideo: string | null = null
  private overVideoOverlay = false
  private videoLeaveTimer?: ReturnType<typeof setTimeout>

  /** Agent-only keyframes may be present but undecodable. Preserve their original bytes for undo and paste. */
  private readonly storedKeyframes = new Map<string, StoredAsset>()

  /** With the Wire tool, the card the pointer is on, which shows its connector ports (X3). */
  private hoveredCardId: string | null = null
  /** A primary press on empty canvas over a wire: selects it on release if it did not become a drag/marquee. */
  private wireClickCandidate: { wireId: string; x: number; y: number } | null = null
  /** Slice 7: the board's proposals and the layer that draws them, on a board kept in a folder; null on the browser's own storage (T29). */
  private readonly pending: PendingProposals | null
  private readonly pendingLayer: PendingLayer | null
  /** T38: the layer is shown (A39's switch); forgotten when the tab closes. */
  private pendingOn = true
  /** The studio theme's accent, which selection boxes and handles are drawn in. Never part of the board. */
  private accent = ACCENT
  private wirePalette: WirePalette = DEFAULT_WIRE_PALETTE
  /** The backdrop the studio theme shows for a board without an appearance of its own. */
  private studioCanvasStyle: Readonly<BoardStyle> = DEFAULT_BOARD_STYLE

  constructor(
    private readonly host: HTMLElement,
    private readonly store: EditingStore,
    private readonly assets: AssetSource = new AssetCache(),
    readonly getPrefs: () => CanvasPrefs = canvasPrefs.get,
    options: EditorOptions = {},
  ) {
    if (store.fonts) this.importedFonts = new ImportedFonts(store.fonts, host.ownerDocument, () => {
      if (this.live) this.scene.onFontsLoaded()
    })
    this.editableRichFields = options.editableRichFields
    this.place = options.place
    this.probeVideo = options.probeVideo ?? ((file) => probeAndExtractVideo(file, file.name || 'video.mp4', { signal: this.videoLifetime.signal }))
    this.canvasEl = document.createElement('canvas')
    host.appendChild(this.canvasEl)
    const { width, height } = host.getBoundingClientRect()
    const canvasSize = { width: Math.max(1, Math.floor(width)), height: Math.max(1, Math.floor(height)) }
    this.canvas = new FrameCanvas(this.canvasEl, {
      ...canvasSize,
      preserveObjectStacking: true,
      stopContextMenu: true,
      // Only the primary button edits. Other buttons are also kept from Fabric at DOM level (bindDomEvents).
      fireRightClick: false,
      fireMiddleClick: false,
      // Every scale is proportional: no Shift free-scaling and no Shift skewing, which the document could not store.
      uniScaleKey: null,
      altActionKey: null,
      // A press with Alt held goes to the selected object when it is under the pointer, even if
      // something lies on top of it (a covered object selected from the layer list). Without
      // Alt a press goes to the front-most object (inside a multi-selection's box, to the
      // selection). Frames are still hit only by label or outline, and a locked object is
      // never the target of a press.
      altSelectionKey: 'altKey',
      selectionColor: 'rgba(108, 123, 242, 0.08)',
      selectionBorderColor: ACCENT,
      selectionLineWidth: 1,
    })
    // The scene layer listens to the canvas before anything else does, so it follows each change
    // before the editor reacts.
    this.scene = new DomScene(this.canvas, host, this.assets, {
      measurer: options.measurer,
      onTextShown: rec => this.importedFonts?.ensure(rec),
      videoPool: this.videoPool,
      gestureActive: () => this.gesture !== null,
      // Rule Y31: cards laid out again (a late font load) arrange the layout frames again, after the layer has finished.
      cardsLaidOut: () => queueMicrotask(() => this.rearrangeLaidOut()),
      // Rule L5: a card of a frame that keeps it arranged wraps as a drawn box (never stored).
      inLayout: (obj) => this.inArrangedFrame(obj),
      onAnimatedReady: () => {
        if (!this.disposed) this.setState({ selection: this.computeSelection() })
      },
    })
    const textHost: TextHost = {
      canvas: this.canvas,
      editable: () => this.editable,
      busy: () => this.busy,
      applying: () => this.applying,
      cropping: () => this.crop !== null,
      disposed: () => this.disposed,
      isNew: (obj) => !this.history.current.objects.some((o) => o.id === idOf(obj)),
      frameRecords: () => this.frameRecords(),
      commit: (coalesceKey) => this.commit(coalesceKey),
      markDirty: () => {
        this.autosaver.markDirty()
        this.notes?.cardsChanged('edit')
      },
      canEditText: (obj) => {
        const td = textDataOf(obj)
        return !this.notes || td?.noteFile === undefined || !this.notes.readOnly({ id: idOf(obj) ?? '', noteFile: td.noteFile })
      },
      markedLines: (obj) => {
        const file = textDataOf(obj)?.noteFile
        return file === undefined || !this.notes ? [] : this.notes.marked(file)
      },
      editEnded: (obj) => {
        if (this.joining?.obj === obj) this.joining = null
        const file = textDataOf(obj)?.noteFile
        if (file !== undefined) this.notes?.editEnded(file)
      },
      syncState: () => this.syncState(),
      syncSelection: () => this.syncSelection(),
      syncCaptions: (edited) => this.syncCaptions(edited),
      shownHistory: () => ({ canUndo: this.state.canUndo, canRedo: this.state.canRedo }),
      openLinkPicker: () => this.openLinkPicker(),
      followsLinkClick: (opt) => this.followsLinkClick(opt),
      joinsFrame: (obj) => this.joinNewText(obj),
      ownerFrames: () => this.ownerFrames(),
      cardResized: (obj) => this.layoutCardResized(obj),
    }
    this.text = new DomTextAdapter(textHost, this.scene)
    this.arranger = new FrameArranger({
      objects: () => this.canvas.getObjects(),
      captionFor: (image) => this.captionFor(image),
      setWrapWidth: (text, width) => this.text.setWrapWidth(text, width),
      syncCard: (text) => this.scene.syncCard(text),
      placeCaption: (caption, image) => {
        const rec = toRecord(caption)
        const parent = toRecord(image)
        if (rec?.type === 'text' && parent && isMediaRecord(parent)) this.positionCaption(caption, image, rec, parent)
      },
      isBlank: (obj) => this.text.isBlank(obj),
      isEdited: (obj) => this.text.editedTarget() === obj,
      measureText: (td) => {
        const rec: TextRecord & LayoutWrap = { id: '', type: 'text', left: 0, top: 0, angle: 0, ...td, inLayout: true }
        return this.scene.measureRecord(rec)
      },
    })

    this.feedback = new FeedbackLayer(new EdgePan(this.canvas, host, (dx, dy) => {
      const vp = this.getViewport()
      this.setViewport({ ...vp, panX: vp.panX + dx, panY: vp.panY + dy })
    }))
    this.state = {
      ready: false,
      agentBoard: false,
      directEdits: false,
      directEditsBusy: false,
      syncingExternal: false,
      readOnly: null,
      reloadSuggested: false,
      tool: 'select',
      handActive: false,
      editingText: false,
      cropping: false,
      gesturing: false,
      videoOverlay: null,
      selection: null,
      viewport: { ...DEFAULT_VIEWPORT },
      canvasSize,
      jumpReturns: false,
      frameDestinations: [],
      objectCount: 0,
      layers: EMPTY_LAYERS,
      canUndo: false,
      canRedo: false,
      save: { kind: 'loading' },
      title: DEFAULT_TITLE,
      appearance: {},
      notice: null,
      copyOffer: null,
      notes: store.notes !== undefined,
      notePicker: null,
    }

    const saving: AutosaverOptions = {
      store,
      // The board with the codes this session knows laid on it (rules L2, L3); the save gives the rest.
      getDoc: () => stampItemCodes(this.getDoc(), this.codes),
      measure: (next) => this.sizeMeasure(next),
      onStored: (doc, token) => {
        this.rememberCodes(doc)
        // Rule L10: a code the save gave shows at once.
        if (this.labelsShown) this.canvas.requestRenderAll()
        // Rule L7: frame pictures are drawn later, never as part of the save.
        this.previews?.stored(doc, token.kind === 'rev' ? token.rev : '')
      },
      bytes: (id) => this.assetBytes(id),
      onConflict: (message) => this.enterReadOnly(message, true),
      onStatus: (save) => {
        const failedNow = save.kind === 'error' && this.state.save.kind !== 'error'
        this.setState({ save })
        // Rule O8: the strip goes at the first edit (a view change marks nothing unsaved in a folder, V1).
        if (save.kind === 'dirty') this.dropOffer()
        if (failedNow) this.notify('error', `Couldn’t save to ${this.place ?? 'this device'}: ${save.message}`)
      },
    }
    this.viewer = options.viewer ? new ViewerSaver(saving) : null
    this.autosaver = this.viewer ?? new Autosaver(saving)

    this.previews = store.saveFramePreview && !this.viewer ? this.createPreviewCapture(store.saveFramePreview.bind(store)) : null
    // Rule L10: placed at each render of the canvas (`after:render`), in the same frame.
    this.labels = new LabelOverlay(host)
    this.noteBadges = new NoteBadgeOverlay(host, (id, kind) => this.pickNoteBadge(id, kind))
    this.notes = store.notes ? this.createNoteSync(store.notes) : null
    this.pending = store.proposals ? this.createPending(store.proposals) : null
    this.pendingLayer = store.proposals ? new PendingLayer(host) : null
    this.labelsShown = this.getPrefs().showLabels
    this.canvas.drawWires = (ctx) => this.renderWires(ctx)
    this.canvas.drawWireOverlay = (ctx) => this.renderWireOverlay(ctx)
    this.bindCanvasEvents()
    if (this.viewer) this.bindViewer()
    else this.bindDomEvents()
    // Whatever adds an item (a load, a paste, an undo), its selection box is drawn in the theme's accent.
    this.canvas.on('object:added', ({ target }) => this.paintSelectionStyle(target))
    this.cleanups.push(canvasPrefs.subscribe(() => {
      const prefs = this.getPrefs()
      const interactionCleared = !prefs.feedback && this.feedback.clearInteraction()
      const snapCleared = !prefs.captionSnap && this.feedback.clearCaptionSnap()
      const labelsChanged = prefs.showLabels !== this.labelsShown
      this.labelsShown = prefs.showLabels
      if (interactionCleared || snapCleared || labelsChanged) this.canvas.requestRenderAll()
    }))
    this.applyToolState()
    this.scene.mount()
  }

  // ---- external store for React -------------------------------------------

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getState = (): EditorState => this.state

  private setState(patch: Partial<EditorState>) {
    if (this.disposed) return
    this.state = { ...this.state, ...patch }
    if (this.hoveredVideo || this.state.selection?.video || this.state.videoOverlay) {
      this.state.videoOverlay = this.videoOverlayBox()
    }
    for (const l of this.listeners) l()
    if (this.deferredExternal && !this.externalSync && !this.isLiveBusy()) {
      queueMicrotask(() => this.flushDeferredExternal())
    }
  }

  // ---- lifecycle ------------------------------------------------------------

  /** True once hydration has finished. Until then the board accepts no edits and nothing is saved. */
  private get live(): boolean {
    return this.state.ready && !this.disposed
  }

  /** Hydrated and not read-only: the only state in which the board may change. In viewer mode, only while a proposal is applied. */
  private get editable(): boolean {
    return this.live && !boardLocked(this.state) && (!this.viewer || this.deciding === 'applying')
  }

  /** A pointer gesture is in progress or being settled: commands and shortcuts wait. */
  private get busy(): boolean {
    return this.gesture !== null
  }

  /**
   * Opens the board: loaded from the store, or as `opening` decided before anything was opened (the
   * first copy and rule 33a of the agent canvas Slice 2 plan): read-only with its sentence, or loaded
   * from the store with a notice once it is open.
   */
  async init(opening?: Promise<BoardOpening>): Promise<void> {
    let open: BoardOpening = { kind: 'load' }
    if (opening) {
      try {
        open = await opening
      } catch (e) {
        open = { kind: 'blocked', partial: null, message: describeLoadFailure(e, this.place) } // not expected: fail closed all the same
      }
      if (this.disposed) return
    }
    await this.openBoard(open)
  }

  private assetBytes(id: string) {
    return this.assets.bytes(id) ?? this.storedKeyframes.get(id)
  }

  // Hydration verifies the presence of agent keyframes without decoding them. Take them from
  // that very same read, so copies and later saves have the originals even after storage pruning.
  private async hydrateForEditing(external?: LoadedBoard) {
    const store = {
      load: async () => {
        const loaded = external ? { ...external, assets: new Map(external.assets) } : await this.store.load()
        if (!loaded || this.disposed) return loaded
        if (external) {
          // A live read only fetches new media. Validate the entire scene against the session cache too.
          for (const id of referencedAssetIds(loaded.doc.objects)) {
            const held = this.assetBytes(id)
            if (held) loaded.assets.set(id, held)
          }
        } else {
          this.setState({ agentBoard: Boolean(loaded.agentBoard), directEdits: Boolean(loaded.directEdits) })
        }
        try {
          await this.importedFonts?.restore(loaded.doc.objects)
        } catch {
          if (!this.disposed) this.notify('error', 'Some fonts are unavailable. Import missing fonts or restore damaged files from a backup.')
        }
        for (const rec of loaded.doc.objects) {
          if (rec.type !== 'video') continue
          for (const id of rec.keyframeAssetIds ?? []) {
            const asset = loaded.assets.get(id)
            if (asset && !this.assets.get(id)) this.storedKeyframes.set(id, asset)
          }
        }
        return loaded
      },
    }
    const outcome = await hydrateBoard(store, async (asset) => {
      if (!this.assets.bytes(asset.id)) await this.assets.decode(asset)
    }, this.editableRichFields, this.place)
    if (outcome.kind === 'restored') {
      for (const [id, asset] of this.storedKeyframes) {
        if (this.disposed) break
        try {
          await this.assets.load(asset)
          this.storedKeyframes.delete(id)
        } catch {
          // A keyframe is never needed to show a card. Its bytes stay available to the saver.
        }
      }
    }
    return outcome
  }

  /** Shows the board `open` says: at the start, and again once the offered copy is in the folder (2f). */
  private async openBoard(open: BoardOpening): Promise<void> {
    const outcome = open.kind === 'blocked' ? open : await this.hydrateForEditing()
    if (this.disposed) return

    switch (outcome.kind) {
      case 'empty':
        this.autosaver.markLoaded(ABSENT)
        break
      case 'restored': {
        let token = outcome.token
        if (outcome.needsWireFence && !this.viewer) {
          // Atomically promote a pre-fence wired v2/v3 row to database/wire version 4 before
          // exposing the editable canvas, so an older v3-capped build at the same origin cannot
          // strip wires before the user's next save. Never mutates or loses data on failure.
          try {
            token = await this.store.save(outcome.doc, token, (id) => this.assetBytes(id))
          } catch (e) {
            if (this.disposed) return
            this.showStoredBoard(outcome.doc)
            this.enterReadOnly(describeLoadFailure(e, this.place), e instanceof BoardConflictError)
            break
          }
          if (this.disposed) return
        }
        this.showStoredBoard(outcome.doc) // ownership is restored exactly as stored, never recomputed
        this.autosaver.markLoaded(token, outcome.doc) // what `token` holds: the board the first entry starts from
        // Only after a complete, successful restore: drop bytes the stored board never referenced.
        // The store re-checks the token, so a prune that arrives after the board changed does nothing.
        if (!this.viewer) void this.store.pruneAssets(referencedAssetIds(outcome.doc.objects), token).catch(() => {
          /* cleanup only; unreferenced bytes are harmless */
        })
        break
      }
      case 'blocked':
        // Fail closed: show what could be shown, but never write or prune anything.
        if (outcome.partial) this.showStoredBoard(outcome.partial)
        this.enterReadOnly(outcome.message) // surfaced by a persistent banner
        break
    }
    // Rule Y31, decision 3: layout frames are arranged on screen as the board opens; nothing is written or marked changed.
    this.arrangeLayouts()
    this.history.reset(this.snapshot())
    // Rule O3: the strip, over the new empty board the folder's own load gave. Not over one that
    // opened read-only, nor (O10) over a board the load brought back: another tab copied first.
    this.offer = open.kind === 'load' && open.offer && outcome.kind === 'empty' && this.state.readOnly === null ? open.offer : null
    this.setState({ ready: true, copyOffer: this.offer ? { message: this.offer.message, copying: false } : null })
    this.applyToolState()
    this.syncState()
    this.splitNoteCards()
    this.notes?.opened()
    void this.pending?.ask() // T30: once the board has loaded
    if (outcome.kind === 'restored' && outcome.outdatedPictures && this.editable) {
      const { doc, token } = outcome
      const objects = () => doc.objects.map((rec) => (rec.type === 'text' ? this.notes?.currentWords(rec) ?? rec : rec))
      this.previews?.outdated(outcome.outdatedPictures, () => ({ ...doc, objects: objects() }), token.kind === 'rev' ? token.rev : '')
    }
    if (open.kind === 'load' && open.notice) this.notify('info', open.notice)
  }

  /**
   * "Copy it here too" (rules O4 to O7): makes the offered copy. While it runs the board cannot be
   * edited and the button cannot be pressed again. Once the folder holds the copy, or another tab's
   * copy landed first, the tab shows the folder's board in place; a copy that could not be made
   * leaves the empty board and the strip as they were, and says why.
   */
  async copyOffered(): Promise<void> {
    if (!this.offer || !this.editable || this.busy) return
    // A title or name being typed, or an edit open on the board, is taken first, and then the strip is gone (O8).
    settleFocusedField()
    this.finishEditing()
    const offer = this.offer
    if (!offer || !this.editable) return
    const tool = this.state.tool
    this.canvas.discardActiveObject()
    this.setState({ copyOffer: { message: offer.message, copying: true } })
    this.applyToolState()
    this.syncState()
    const outcome = await offer.copy()
    if (this.disposed || this.offer !== offer) return
    switch (outcome.kind) {
      case 'copied':
      case 'refused':
        this.offer = null
        await this.openBoard({ kind: 'load', ...(outcome.kind === 'copied' && { notice: outcome.notice }) })
        if (this.disposed) return
        break
      case 'new': // the browser's board was emptied meanwhile: there is nothing left to offer
        this.offer = null
        this.setState({ copyOffer: null })
        break
      case 'blocked':
        this.setState({ copyOffer: { message: offer.message, copying: false } })
        this.notify('error', outcome.message)
        break
    }
    // Keys pressed while the copy ran fell back to the hand; the tool chosen before comes back.
    if (this.editable && this.state.tool !== tool) this.switchTool(tool)
    this.applyToolState()
    this.syncState()
  }

  /** Close (rule O9): the strip is hidden for this tab. */
  closeCopyOffer() {
    if (this.state.copyOffer?.copying) return
    this.dropOffer()
  }

  private dropOffer() {
    if (!this.offer || this.state.copyOffer?.copying) return
    this.offer = null
    this.setState({ copyOffer: null })
  }

  /**
   * Makes the session read-only for good (a board that could not be loaded in full, or
   * one another tab has changed since this tab's last save). Nothing is written from
   * here on. An unfinished gesture is undone, images still being imported are dropped,
   * and any text being typed stays visible but is not committed.
   */
  private enterReadOnly(message: string, reloadSuggested = false) {
    if (this.disposed) return
    this.autosaver.disable(message)
    this.clearFeedback()
    this.cancelGesture()
    this.cancelCrop() // before leaving the edit below, which would apply it
    this.offer = null // nothing is offered over a read-only board
    this.setState({ readOnly: message, reloadSuggested, tool: 'hand', copyOffer: null }) // not editable from here on, so leaving the edit below commits nothing
    this.dropStagedImports()
    this.finishEditing()
    this.selectedWireId = null
    this.hoveredWireId = null
    this.hoveredPort = null
    this.hoveredCardId = null
    this.wireClickCandidate = null
    this.canvas.discardActiveObject()
    this.applyToolState()
    this.canvas.upperCanvasEl.style.cursor = this.canvas.defaultCursor // the hand at once, not only after the next mouse move
    this.syncState()
  }

  private showStoredBoard(doc: BoardDoc) {
    this.codes = new Map()
    this.rememberCodes(doc)
    this.applyRecords(doc)
    this.setState({ title: doc.title, appearance: doc.appearance ?? {} })
    this.setViewport(doc.viewport, false)
  }

  /**
   * Draws selection, wires and previews in the studio theme's colours. Only how the canvas looks
   * changes: nothing on the board, in its history or in its save state. `canvasDark` says whether
   * the backdrop on screen (the board's own, or the theme's) is dark.
   */
  setStudioTheme(theme: StudioTheme, canvasDark = isDarkHexColor(theme.canvas.background)) {
    if (this.disposed) return
    this.studioCanvasStyle = theme.canvas
    this.accent = theme.accent
    this.wirePalette = { accent: theme.accent, wire: theme.wireColor, wireHover: theme.wireHoverColor, halo: theme.wireHalo, portStroke: theme.portStroke }
    this.feedback.setAccent(theme.accent)
    const c = this.canvas
    c.framePalette = { accent: theme.accent, ...frameColorsFor(theme, canvasDark) }
    c.selectionColor = theme.selectionFill
    c.selectionBorderColor = theme.accent
    for (const obj of c.getObjects()) this.paintSelectionStyle(obj)
    const active = c.getActiveObject()
    if (active) this.paintSelectionStyle(active)
    c.requestRenderAll()
  }

  /** An item's selection box and handle outlines in the theme's accent; the handles stay white inside. */
  private paintSelectionStyle(obj: FabricObject) {
    obj.set({ borderColor: this.accent, cornerStrokeColor: this.accent })
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.importedFonts?.dispose()
    this.clearFeedback()
    if (this.noticeTimer) clearTimeout(this.noticeTimer)
    this.gesture?.wire?.end()
    this.gesture = null // invalidates any queued settlement
    this.stagedImports = []
    this.stagedReplacements = []
    this.pan?.end()
    this.crop?.drag?.end()
    this.crop = null
    this.text.dispose() // an edit in progress ends; nothing is committed (the board is no longer editable)
    for (const c of this.cleanups.splice(0)) c()
    this.autosaver.dispose()
    this.previews?.dispose()
    this.listeners.clear()
    this.labels.dispose()
    this.notes?.dispose()
    this.pending?.dispose()
    this.pendingLayer?.dispose()
    this.noteBadges.dispose()
    clearTimeout(this.videoLeaveTimer)
    this.videoLifetime.abort()
    this.storedKeyframes.clear()
    this.videoPool.dispose()
    this.scene.dispose()
    this.assets.dispose()
    void this.canvas.dispose()
    this.host.replaceChildren()
  }

  // ---- document ---------------------------------------------------------------

  /** Everything on the canvas as records: frames and content, each back to front. */
  private snapshot(): Scene {
    const frames: FrameRecord[] = []
    const objects: Scene['objects'] = []
    for (const obj of this.canvas.getObjects()) {
      const frame = toFrameRecord(obj)
      if (frame) {
        frames.push(frame)
        continue
      }
      // A blank text is not content: it exists on the canvas only while it is being typed
      // into, and is discarded when that edit ends. Keeping it out of the scene means no
      // save (whatever triggered it: typing, a pan, a title edit) and no history step can
      // ever hold one.
      if (this.text.isBlank(obj)) continue
      const rec = toRecord(obj)
      if (rec) objects.push(rec)
    }
    const frameIds = new Set(frames.map((f) => f.id))
    const wires = pruneWires(this.wires, frameIds, new Set(objects.map((o) => o.id))).map((w) => ({ ...w }))
    return wires.length > 0 ? { frames, objects, wires } : { frames, objects }
  }

  /**
   * What a save should store right now. A save never sees an unfinished gesture or an open
   * crop: while one exists the scene is the one from before it. Title and viewport are always live.
   */
  private getDoc(): BoardDoc {
    // After dispose the canvas is being cleared: a scene read now would describe an empty board.
    // The autosaver never asks then; refusing makes sure no save can ever store that.
    if (this.disposed) throw new Error('The editor has been disposed.')
    const scene = this.gesture ? this.gesture.base : this.crop ? this.crop.base : this.snapshot()
    const { appearance, title } = this.state
    return { version: DOC_VERSION, title, ...scene, viewport: this.getViewport(), ...((appearance.style || appearance.presets) && { appearance }) }
  }

  /** Keeps the label codes `doc` (a board loaded or saved) gives its frames and items (rules L2, L3). */
  private rememberCodes(doc: BoardDoc) {
    for (const rec of [...doc.frames, ...doc.objects]) if (rec.code !== undefined) this.codes.set(rec.id, rec.code)
  }

  /**
   * What the cards of `next` (the board a save is about to store) measure right now (rules Z1 to Z7
   * of the Slice 4 plan): a text's height as its card is drawn, in board units, the sheet's on paper,
   * before rotation, when the card is laid out from that very record (`DomScene.drawnHeightOf`); an
   * image's original size in pixels once it is decoded. Null where the editor cannot say.
   */
  private sizeMeasure(next: BoardDoc): SizeMeasure {
    const texts = new Map<string, TextRecord>()
    const videos = new Map<string, Size>()
    for (const o of next.objects) {
      if (o.type === 'text') texts.set(o.id, o)
      if (o.type === 'video' && o.sourceWidth && o.sourceHeight) videos.set(o.assetId, { width: o.sourceWidth, height: o.sourceHeight })
    }
    return {
      textHeight: (id) => {
        const rec = texts.get(id)
        return rec && !this.disposed ? this.scene.drawnHeightOf(rec) : null
      },
      imageSize: (assetId) => {
        const video = videos.get(assetId)
        if (video) return video
        const el = this.disposed ? undefined : this.assets.get(assetId)
        // As the scene layer sizes the picture it draws (`renderImage`).
        const width = (el?.naturalWidth || el?.width) ?? 0
        const height = (el?.naturalHeight || el?.height) ?? 0
        return width > 0 && height > 0 ? { width, height } : null
      },
    }
  }

  /**
   * Records the live board as a history step. A no-op when nothing changed: no history
   * entry and no save. Attachments settle before the snapshot, as part of the same step.
   */
  private commit(coalesceKey?: string) {
    if (this.applying || !this.editable || this.gesture || this.crop) return
    // Rule Y47.9: nothing done during the first edit of a new text started in a layout frame makes an undo
    // step of its own (a font size changed while it is typed into, the one command that records a step during
    // an edit, or anything else). The change is saved, as typing is, and is part of the one step that ends the
    // edit, in which the text joins the frame (Y47 point 3).
    if (this.joining && this.text.editedTarget() === this.joining.obj) {
      // As `history.push` would: nothing is marked when the board is the step on screen (a blank text is not in it).
      if (!sceneEqual(this.snapshot(), this.history.current)) this.autosaver.markDirty()
      this.syncState()
      return
    }
    this.syncCaptions()
    this.dropLooseLayoutFields()
    // Rule Y20: every step is recorded already arranged. No command or gesture arranges by itself.
    this.arrangeLayouts()
    const recorded = this.history.push(this.snapshot(), coalesceKey)
    if (recorded) {
      this.autosaver.markDirty()
      // T7: a line offering Undo offers it for the last step only.
      if (this.state.notice?.undo) this.setState({ notice: null })
    }
    this.notes?.cardsChanged(this.deleting ? 'delete' : 'edit')
    this.syncState()
  }

  // ---- frames with layout (docs/agent-canvas-slice-8-plan.md, Step 8b) ------------------------

  /**
   * Rule Y20: puts the cards of every layout frame in their places (Y21: texts wrapped to their slot,
   * images scaled to it, captions placed again), and stores the column each masonry place reports (M4).
   * Arranging an arranged board changes nothing (Y14). A multi-selection holding a card that moves is
   * formed again around it. True when anything moved.
   */
  private arrangeLayouts(): boolean {
    // Rule R6: a text that stopped being a tile of a Rows frame takes the size it was drawn at as its own,
    // before anything is measured, so another layout fits it from there.
    const folded = this.foldLeftTiles()
    // Rule L5: a card that joined or left an arranged frame (or whose frame turned layout on or off) is
    // drawn by its new wrapping rule before anything is measured.
    this.scene.syncLayoutWrap()
    const plans = this.arranger.plan()
    const moving = plans.filter((plan) => this.arranger.changes(plan))
    if (moving.length === 0) return folded
    const active = this.canvas.getActiveObject()
    const regroup = active instanceof ActiveSelection && plans.some((plan) => active.getObjects().includes(plan.obj) || (plan.caption !== undefined && active.getObjects().includes(plan.caption)))
    const members = regroup ? active.getObjects().slice() : []
    const epoch = this.selectionEpoch
    if (regroup) this.canvas.discardActiveObject() // members take their absolute places
    this.arranger.apply(plans)
    if (regroup) {
      this.selectByIds(members)
      this.selectionEpoch = epoch
    }
    this.canvas.requestRenderAll()
    return true
  }

  /**
   * Rule R6: every text drawn at a tile's scale that is no longer a tile of a Rows frame (dragged out, pasted
   * or duplicated elsewhere, its frame deleted, the layout changed or turned off, its picture gone out) has
   * the scale folded into its letter size, wrap width and heights, as a corner drag is folded, and is an
   * ordinary text at the size it was drawn. True when any was.
   */
  private foldLeftTiles(): boolean {
    const objects = this.canvas.getObjects()
    const rows = new Set(objects.flatMap((o) => (isFrame(o) && arrangedLayoutOf(o) === 'rows' ? [idOf(o)] : [])))
    const images = new Map(objects.flatMap((o) => (isMedia(o) ? [[idOf(o), o] as const] : [])))
    const left = objects.filter((o) => {
      if (!isTile(o)) return false
      const picture = captionOf(o) !== undefined ? images.get(captionOf(o)) : undefined
      const owner = picture ? ownerOf(picture) : ownerOf(o)
      return owner === undefined || !rows.has(owner)
    })
    if (left.length === 0) return false
    const active = this.canvas.getActiveObject()
    const regroup = active instanceof ActiveSelection && left.some((o) => active.getObjects().includes(o)) ? active.getObjects().slice() : null
    const epoch = this.selectionEpoch
    if (regroup) this.canvas.discardActiveObject() // the texts take their absolute places first
    for (const o of left) {
      setTile(o, false)
      this.text.normalizeScale(o)
    }
    if (regroup) {
      this.selectByIds(regroup)
      this.selectionEpoch = epoch
    }
    this.canvas.requestRenderAll()
    return true
  }

  /**
   * Rule L5: whether an item belongs to a frame that keeps it arranged. Asked whenever a card is drawn, so it
   * stops at once for a loose item and looks among the frames only (they come first in the stacking order).
   */
  private inArrangedFrame(obj: FabricObject): boolean {
    const owner = ownerOf(obj)
    if (owner === undefined || isFrame(obj)) return false
    const frame = this.canvas.getObjects().find((o) => isFrame(o) && idOf(o) === owner)
    return frame !== undefined && arrangedLayoutOf(frame) !== undefined
  }

  /** Rule Y44: an item that belongs to no frame carries neither `span` nor `column`. Removed in the step in which it left. */
  private dropLooseLayoutFields() {
    for (const o of this.canvas.getObjects()) {
      if (isFrame(o) || ownerOf(o) !== undefined) continue
      if (spanOf(o) !== undefined || itemColumnOf(o) !== undefined) setItemLayout(o, { span: undefined, column: undefined })
    }
  }

  /**
   * Layout frames arranged again with no history step, as when the board opens (rule Y31, decision 3): the
   * step on screen becomes what was arranged, and the steps that can be redone stay. After cards were laid
   * out again (a late font load, Y31), a note's words arriving from its file (Y20), Undo and Redo, and a
   * cancelled gesture (Y48). Under the same conditions as any arranging (no gesture). While a text is typed
   * into, only the places change; the step that ends the edit holds them. True when the step on screen
   * changed, so what is saved differs from it until the next save.
   */
  private rearrangeLaidOut(): boolean {
    if (this.disposed || !this.live || this.gesture || this.applying || this.crop) return false
    const typing = this.text.editedTarget()
    if (!this.arrangeLayouts() || typing) return false
    const next = this.snapshot()
    const current = this.history.current
    if (sceneEqual(next, current)) return false
    this.history.map((scene) => (scene === current ? next : scene))
    return true
  }

  /**
   * Rule Y47, points 3 and 5: the first edit of a new text started in a layout frame ended with words in
   * it. It joins that frame at the place `dropAt` gives for the point pressed (in masonry, the column it
   * names), judged against the frame as it stands without it, whatever its box has grown to; the step
   * that ends the edit then gives it the frame's size and makes room (Y20), as one undo step. Without a
   * point (Add text) it goes after the rest (M9). False when the text is not such a one, or that frame is
   * no longer a layout frame on the board: it is then owned as any new text is.
   */
  private joinNewText(obj: FabricObject): boolean {
    const j = this.joining
    if (!j || j.obj !== obj) return false
    this.joining = null
    const frame = this.arranger.layoutFrames().find((f) => idOf(f) === j.frameId)
    const standing = frame ? this.arranger.standing(frame) : null
    if (!standing) return false
    setOwner(obj, j.frameId)
    this.placeArrivals(j.frameId, [obj], standing, j.point)
    return true
  }

  /** Rule Y22: a card typed into grows, and the cards after it move, with no history step. */
  private layoutCardResized(obj: FabricObject) {
    if (!this.editable || this.busy || this.crop || this.applying) return
    if (!this.arranger.layoutFrameOfItem(obj)) return
    this.arrangeLayouts()
  }

  /**
   * Rules Y29, H1: a card of a frame that keeps it arranged shows no size handle, except that a card of a
   * Masonry or Grid frame showing two columns or more shows its left and right side handles, which set how
   * many columns it takes. A caption shows none. The turn handle stays. Given whenever the state is synced,
   * so a change of selection, layout, frame width or number of columns changes them at once.
   */
  private applyLayoutHandles() {
    const sides = new Map(this.arranger.layoutFrames().map((f) => [idOf(f), takesSpan(f)]))
    for (const o of this.canvas.getObjects()) {
      if (isFrame(o)) continue
      const owner = sides.get(ownerOf(o))
      setLayoutHandles(o, owner === undefined ? 'free' : owner && !captionOf(o) ? 'sides' : 'turn')
    }
  }

  /**
   * Rules H1, H2, H4, H5: a press on `corner` of `target` that pulls its side handle in a Masonry or Grid
   * frame (it shows its side handles), with the card's place as it stands; null for any other press.
   */
  private spanPullOf(target: FabricObject, corner: string, standing: ReadonlyMap<string, Standing>): SpanPull | null {
    if ((corner !== 'ml' && corner !== 'mr') || target instanceof ActiveSelection || isLocked(target) || layoutHandlesOf(target) !== 'sides') return null
    const id = idOf(target)
    const frameId = ownerOf(target)
    const s = frameId !== undefined ? standing.get(frameId) : undefined
    const place = s?.placed.find((p) => p.id === id)
    if (!s || !place || id === undefined) return null
    const width = columnWidth(s.frame.width, s.settings.columns)
    const span = spanOf(target) === 2 ? 2 : 1
    const count = s.settings.columns
    // Rule H4: the column the card's place starts in (the left of two), as it is drawn.
    const left = Math.max(0, Math.min(count - span, Math.round((place.left - s.frame.left - LAYOUT_PAD) / (width + LAYOUT_GAP))))
    const columns = showsAllColumns(s.frame, s.settings) && count >= 2 ? { count, left } : null
    return { card: target, id, frameId: s.frameId, corner, left: place.left, right: place.left + place.width, columnWidth: width, span, columns, change: null }
  }

  /**
   * Rules H4, H5: what the card would store at `span`, or null when that is the span it has. In masonry
   * with all its columns showing a card grows toward the handle pulled (by its right handle, its column and
   * the next; by its left, the one before and its own), or to the other side where there is no column, and
   * remembers the left of the two; brought back to one column it keeps the left of its two by its right
   * handle, the right by its left. Elsewhere only the span changes.
   */
  private spanChange(p: SpanPull, span: 1 | 2): { span?: 2; column?: number } | null {
    if (span === p.span) return null
    if (!p.columns) return span === 2 ? { span: 2 } : {}
    const { count, left } = p.columns
    if (span === 2) return { span: 2, column: p.corner === 'mr' ? Math.min(left, count - 2) : Math.max(left - 1, 0) }
    return { column: p.corner === 'mr' ? left : Math.min(left + 1, count - 1) }
  }

  /**
   * Rules H2, H3: the side handle moved to the pointer of `e`. The dragged width is measured across the board
   * from the edge of the card's place opposite the handle (Y15), and the frame is drawn as letting go there
   * would leave it: the card one column wide or two, never in between, the other cards round it.
   */
  private pullSpan(g: Gesture, p: SpanPull, e: TPointerEvent) {
    const at = this.canvas.getScenePoint(e)
    const dragged = p.corner === 'mr' ? at.x - p.left : p.right - at.x
    p.change = this.spanChange(p, spanFromWidth(p.columnWidth, dragged))
    this.showLayoutPreview(g, p.change ? { frames: new Set([p.frameId]), cards: new Map([[p.id, p.change]]) } : null)
  }

  /**
   * Rule H6: a side handle let go. The frame is put back as it stood and the card takes the span (and in
   * masonry the column) last drawn; the step that ends the gesture arranges it (Y20), so the frame is drawn
   * as it was while the handle was held, in one undo step, and with none when nothing changed.
   */
  private settleSpan(g: Gesture, p: SpanPull) {
    this.showLayoutPreview(g, null)
    if (p.change) setItemLayout(p.card, { span: p.change.span, ...(p.change.column !== undefined && { column: p.change.column }) })
  }

  /**
   * Draws layout frames as letting go would leave them, during the gesture `g` (rules H3, D2): the frames the
   * last preview drew are put back as they stood when the gesture began (`g.base`), then the frames of
   * `preview` are arranged by it. Null puts the frames back alone. Drawn again only when what it shows
   * changes. Nothing is stored: while the gesture lasts a save, the history, the reading form and the
   * frames' stored previews are given `g.base` (`getDoc`); the live view and an agent's pictures show what
   * is drawn, as for any gesture (D6); Esc and the other cancels put every card back (`cancelGesture`,
   * Y32). A held card (`preview.held`, the cards being dragged) is neither put back nor moved. No other
   * card of these frames may be in a multi-selection.
   */
  private showLayoutPreview(g: Gesture, preview: LayoutPreview | null) {
    const key = preview ? previewKey(preview) : ''
    if ((g.preview?.key ?? '') === key) return
    const held = preview?.held ?? g.preview?.held ?? NO_IDS
    if (g.preview) this.putBackCards(g.base, g.preview.frames, held)
    if (preview) this.arranger.apply(this.arranger.plan(preview), false)
    g.preview = { key, frames: preview?.frames ?? NO_IDS, held }
    this.canvas.requestRenderAll()
  }

  /**
   * Rules D1 to D3, D9: what letting go of the drag `g` at `point` would do to the layout frames, as a
   * preview, or null when it would change none. Worked out as the release works it out (`applyOwnership`,
   * `dropIntoLayouts`): each dragged card's owner against the reaches as they stood (Y13, L1), its place
   * by `dropAt` on the arrangement as it stood, and a drop that moves nothing drawn as the frame stood
   * (Y26). A selection that holds a frame makes no room (D9).
   */
  private dragRoom(g: Gesture, target: FabricObject, point: Point): LayoutPreview | null {
    const standing = g.standing
    if (!standing || standing.size === 0) return null
    const members = target instanceof ActiveSelection ? target.getObjects().slice() : [target]
    if (members.some((m) => isFrame(m))) return null
    const idOrEmpty = (o: FabricObject) => idOf(o) ?? ''
    const before = new Map(g.base.objects.map((rec) => [rec.id, rec]))
    // A caption dragged without its picture comes off it at release (`detachTransformedCaptions`) and is then a card.
    const transformed = new Set(members.map(idOrEmpty))
    const detached = new Set<string>()
    for (const m of members) {
      if (!captionOf(m)) continue
      const rec = toRecord(m)
      const was = before.get(idOrEmpty(m))
      if (rec?.type === 'text' && was?.type === 'text' && captionWillDetach(was, rec, transformed)) detached.add(rec.id)
    }
    const cards = members.filter((m) => !captionOf(m) || detached.has(idOrEmpty(m)))
    const frames = this.framesByReach(g.base.frames, standing)
    const owners = new Map(cards.map((m) => [m, ownerAfterManipulation(ownerOf(m), centerOf(m), frames, NO_FRAMES)]))
    const touched = new Set<string>()
    for (const m of cards) {
      for (const frameId of [ownerOf(m), owners.get(m)]) if (frameId !== undefined && standing.has(frameId)) touched.add(frameId)
      const image = detached.has(idOrEmpty(m)) ? this.canvas.getObjects().find((o) => idOf(o) === captionOf(m)) : undefined
      const imageFrame = image && ownerOf(image)
      if (imageFrame !== undefined && standing.has(imageFrame)) touched.add(imageFrame)
    }
    const held = new Set([...members, ...(g.carry?.followers ?? []).map((f) => f.obj)].map(idOrEmpty))
    const ownerAfter = (o: FabricObject) => (owners.has(o) ? owners.get(o) : ownerOf(o))
    const isCard = (o: FabricObject) => !isFrame(o) && (!captionOf(o) || detached.has(idOrEmpty(o))) && (this.text.editedTarget() === o || !this.text.isBlank(o))
    const remembered = new Map(g.base.objects.map((rec) => [rec.id, rec.column]))
    const shown = new Set<string>()
    const order = new Map<string, readonly string[]>()
    const changes = new Map<string, { span?: 2; column?: number | null }>()
    for (const frameId of touched) {
      const s = standing.get(frameId)!
      const all = this.canvas.getObjects().filter((o) => isCard(o) && ownerAfter(o) === frameId)
      const allIds = all.map(idOrEmpty)
      const stood = new Set(s.placed.map((p) => p.id))
      const loses = s.placed.some((p) => !allIds.includes(p.id)) || detached.size > 0
      const dropped = all.filter((o) => owners.has(o))
      const ids = dropped.map(idOrEmpty)
      // Rule Y44: a card that changes frame loses its span and its column.
      for (const o of dropped) if (ownerOf(o) !== frameId) changes.set(idOrEmpty(o), { column: null })
      if (dropped.length === 0) {
        shown.add(frameId)
        order.set(frameId, allIds)
        continue
      }
      const single = dropped.length === 1 ? dropped[0]! : undefined
      const wide = single !== undefined && spanOf(single) === 2 && stood.has(idOrEmpty(single))
      const dragged: Dragged = { ids: ids.filter((id) => stood.has(id)), ...(wide && { span: 2 as const, middle: centerOf(single).x }) }
      const drop = dropAt(s.frame, s.settings, s.placed, point, dragged)
      const others = all.filter((o) => !dropped.includes(o)).map(idOrEmpty)
      const next = orderAfterDrop(others, ids, drop)
      const columns = new Map(all.map((o) => [idOrEmpty(o), itemColumnOf(o)]))
      if (drop.column !== undefined) for (const id of ids) columns.set(id, drop.column)
      const pieces = new Map(all.map((o) => [idOrEmpty(o), this.arranger.pieceOf(o, frameId)]))
      if (ids.every((id) => stood.has(id)) && dropMovesNothing(s.frame, s.settings, s.placed, next, pieces, columns, remembered)) {
        // Rules Y26, D3: over its own place the frame stands as it stood, unless it loses a card.
        if (!loses) continue
        shown.add(frameId)
        order.set(frameId, allIds)
        continue
      }
      shown.add(frameId)
      order.set(frameId, next)
      if (drop.column !== undefined) {
        for (const o of dropped) {
          const id = idOrEmpty(o)
          changes.set(id, { ...(ownerOf(o) === frameId && spanOf(o) === 2 && { span: 2 as const }), column: drop.column })
        }
      }
    }
    if (shown.size === 0) return null
    return { frames: shown, cards: changes, held, detached, order }
  }

  /**
   * Rules D2, D10: the drag of `g` moved to the pointer of `e`. Every layout frame is drawn as letting go
   * would leave it, except while the dashed caption outline shows: then every frame stays as it was last
   * drawn.
   */
  private makeRoom(g: Gesture, transform: Transform, e: TPointerEvent) {
    if (this.feedback.captionSnap) return
    const at = this.canvas.getScenePoint(e)
    this.showLayoutPreview(g, this.dragRoom(g, transform.target, { x: at.x, y: at.y }))
  }

  /** Re-evaluate snapping and the gap together, even when only Ctrl or Cmd changed. */
  private previewDrag(g: Gesture, transform: Transform, e: MouseEvent) {
    if (this.getPrefs().captionSnap) {
      this.feedback.captionSnap = this.state.tool === 'select' && !suppressesSnap(e)
        ? this.text.findCaptionSnap(transform.target, this.canvas.getObjects(), this.canvas.getZoom(), this.feedback.captionSnap)
        : null
    }
    this.makeRoom(g, transform, e)
  }

  private updateSnapModifier(e: KeyboardEvent) {
    const g = this.gesture
    if (g?.kind !== 'transform' || g.transform?.action !== 'drag' || !this.getPrefs().captionSnap) return
    const pointer = this.feedback.edgePan.updateModifiers(e)
    if (!pointer) return
    this.previewDrag(g, g.transform, pointer)
    this.canvas.requestRenderAll()
  }

  /**
   * Puts the cards of `frames` (and the captions of their pictures) back as `base` holds them: place, size,
   * angle and, for a text, its wrap width and letter size. Cards in `except` stay as they are.
   */
  private putBackCards(base: Scene, frames: ReadonlySet<string>, except: ReadonlySet<string>) {
    if (frames.size === 0) return
    const records = new Map(base.objects.map((rec) => [rec.id, rec]))
    const members = new Set(base.objects.flatMap((rec) => (rec.frameId !== undefined && frames.has(rec.frameId) && !except.has(rec.id) ? [rec.id] : [])))
    for (const o of this.canvas.getObjects()) {
      const rec = isFrame(o) ? undefined : records.get(idOf(o) ?? '')
      if (!rec || except.has(rec.id)) continue
      if (!members.has(rec.id) && !(rec.type === 'text' && rec.captionOf !== undefined && members.has(rec.captionOf))) continue
      this.restoreCard(o, rec)
    }
  }

  /**
   * Puts a card back as `rec` holds it: place, angle and size; for a text its card data and, for a tile of a
   * Rows frame, the scale it is drawn at (rule R5). Not inside a multi-selection.
   */
  private restoreCard(o: FabricObject, rec: ObjectRecord) {
    if (rec.type === 'text') {
      setTextData(o, textDataFrom(rec))
      const s = rec.scale ?? 1
      setTile(o, rec.scale !== undefined)
      o.set({ scaleX: s, scaleY: s, angle: rec.angle, left: rec.left, top: rec.top })
      this.scene.syncCard(o)
    } else {
      o.set({ scaleX: rec.scaleX, scaleY: rec.scaleY, angle: rec.angle, left: rec.left, top: rec.top })
    }
    o.setCoords()
  }

  /**
   * Puts `order` (things on the canvas) into that order within the stack places they already hold, as
   * Y16 does. Everything else stays in its place.
   */
  private restackWithin(order: readonly FabricObject[]) {
    const all = this.canvas.getObjects()
    const slots = order.map((o) => all.indexOf(o)).sort((a, b) => a - b)
    if (slots.some((i) => i < 0) || order.every((o, k) => all[slots[k]!] === o)) return
    const next = all.slice()
    slots.forEach((slot, k) => {
      next[slot] = order[k]!
    })
    const active = this.canvas.getActiveObject()
    const regroup = active instanceof ActiveSelection ? active.getObjects().slice() : null
    const epoch = this.selectionEpoch
    if (regroup) this.canvas.discardActiveObject()
    next.forEach((o, index) => {
      if (this.canvas.getObjects()[index] !== o) this.canvas.moveObjectTo(o, index)
    })
    if (regroup) {
      this.selectByIds(regroup)
      this.selectionEpoch = epoch
    }
  }

  /**
   * The frames as ownership judges them (rules Y13, Y23, Y25, L1): a layout frame by its reach as it
   * stood (`standing`), unless it is transformed itself; any other frame by its rectangle.
   */
  private framesByReach(frames: readonly FrameRecord[], standing: ReadonlyMap<string, Standing>, transformed: ReadonlySet<string> = NO_FRAMES): FrameRecord[] {
    return frames.map((f) => {
      const s = standing.get(f.id)
      return s && !transformed.has(f.id) ? { ...f, left: s.reach.left, top: s.reach.top, width: s.reach.width, height: s.reach.height } : f
    })
  }

  /**
   * Rules Y23, Y24, Y43, M8: things that arrived in a layout frame at `point` go in at the place `dropAt`
   * gives (in masonry, remembering the column it names). Without a point they stay where the stack puts
   * them, after the rest, and are dealt (M9). `arrived`: in their stacking order.
   */
  private placeArrivals(frameId: string, arrived: readonly FabricObject[], standing: Standing, point: Point | undefined) {
    if (!point || arrived.length === 0) return
    const drop = dropAt(standing.frame, standing.settings, standing.placed, point, { ids: [] })
    // What arrived is restacked with the rest.
    const members = this.arranger.members(frameId)
    const byId = new Map([...members, ...arrived].map((o) => [idOf(o) ?? '', o]))
    const others = members.filter((o) => !arrived.includes(o)).map((o) => idOf(o) ?? '')
    const order = orderAfterDrop(others, arrived.map((o) => idOf(o) ?? ''), drop)
    for (const o of arrived) setItemLayout(o, { column: drop.column })
    this.restackWithin(order.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])))
  }

  /**
   * Rules Y23, Y26, L1, L2, L4: cards dragged and let go at `point` in a layout frame they belong to now
   * take the place `dropAt` gives against the frame as it stood when the drag began. A drop after which
   * every card stands where it stood, remembering the column it remembered, changes nothing (Y26).
   */
  private dropIntoLayouts(base: Scene, members: readonly FabricObject[], standing: ReadonlyMap<string, Standing>, point: Point, transformed: ReadonlySet<string>) {
    const cards = members.filter((m) => !isFrame(m) && !captionOf(m))
    const frames = new Set<string>()
    for (const m of cards) {
      const owner = ownerOf(m)
      if (owner !== undefined && standing.has(owner) && !transformed.has(owner)) frames.add(owner)
    }
    const remembered = new Map(base.objects.map((rec) => [rec.id, rec.column]))
    for (const frameId of frames) {
      const s = standing.get(frameId)!
      const all = this.arranger.members(frameId)
      const byId = new Map(all.map((o) => [idOf(o) ?? '', o]))
      const dropped = all.filter((o) => cards.includes(o))
      const ids = dropped.map((o) => idOf(o) ?? '')
      const stood = new Set(s.placed.map((p) => p.id))
      const single = dropped.length === 1 ? dropped[0]! : undefined
      const wide = single !== undefined && spanOf(single) === 2 && stood.has(idOf(single) ?? '')
      const dragged: Dragged = { ids: ids.filter((id) => stood.has(id)), ...(wide && { span: 2 as const, middle: centerOf(single).x }) }
      const drop = dropAt(s.frame, s.settings, s.placed, point, dragged)
      const others = all.filter((o) => !dropped.includes(o)).map((o) => idOf(o) ?? '')
      const order = orderAfterDrop(others, ids, drop)
      const columns = new Map(all.map((o) => [idOf(o) ?? '', itemColumnOf(o)]))
      if (drop.column !== undefined) for (const id of ids) columns.set(id, drop.column)
      // The pieces as the arrangement takes them (rule E5: a text card `flows`); each is measured as it stood.
      const pieces = new Map(all.map((o) => [idOf(o) ?? '', this.arranger.pieceOf(o, frameId)]))
      if (ids.every((id) => stood.has(id)) && dropMovesNothing(s.frame, s.settings, s.placed, order, pieces, columns, remembered)) continue
      if (drop.column !== undefined) for (const o of dropped) setItemLayout(o, { column: drop.column })
      this.restackWithin(order.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])))
    }
  }

  /** The one selected frame, when a layout command may change it (rule Y19); null otherwise. */
  private layoutTarget(): FabricObject | null {
    if (!this.editable || this.busy || this.crop) return null
    const active = this.canvas.getActiveObject()
    return active && !(active instanceof ActiveSelection) && isFrame(active) && !isLocked(active) ? active : null
  }

  /**
   * The layout control (rules Y16 to Y19, M3, M7): `null` is Freeform. Turning layout on from Freeform
   * puts the frame's cards in reading order within the stack places they hold, with no remembered
   * column; switching from another layout keeps the order and the columns; turning it off removes the
   * field and every remembered column and moves nothing. One undo step. Nothing before the board has
   * loaded, on a read-only board, on a locked frame, mid-gesture or mid-crop; a text edit is finished
   * first.
   */
  chooseLayout(layout: ArrangedLayout | null) {
    if (!this.layoutTarget()) return
    this.finishEditing()
    const frame = this.layoutTarget()
    const frameId = frame ? idOf(frame) : undefined
    if (!frame || frameId === undefined) return
    const current = frameLayoutOf(frame)
    if ((current ?? null) === layout) return
    const members = this.arranger.members(frameId)
    if (layout === null) {
      setFrameLayout(frame, undefined)
      for (const o of this.canvas.getObjects()) if (ownerOf(o) === frameId) setItemLayout(o, { column: undefined })
    } else {
      if (current === undefined) {
        const order = readingOrderOf(this.getDoc())(members.map((o) => idOf(o) ?? ''))
        const byId = new Map(members.map((o) => [idOf(o) ?? '', o]))
        for (const o of members) setItemLayout(o, { column: undefined })
        this.restackWithin(order.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])))
      }
      setFrameLayout(frame, layout)
    }
    this.canvas.requestRenderAll()
    this.commit()
  }

  /**
   * The Columns stepper of a masonry or grid frame (rules Z3, M6, L3, E2). In masonry: raised, nothing
   * changes column and the new column is empty; lowered, every card forgets its column and all are dealt
   * again. In a grid the number alone changes: no card's remembered masonry column is touched (M3). The +
   * stops at 8 and while one more column would not show. One undo step, under the guards of the layout
   * control.
   */
  changeColumns(delta: 1 | -1) {
    if (!this.layoutTarget()) return
    this.finishEditing()
    const frame = this.layoutTarget()
    const frameId = frame ? idOf(frame) : undefined
    const layout = frame ? arrangedLayoutOf(frame) : undefined
    if (!frame || frameId === undefined || (layout !== 'masonry' && layout !== 'grid')) return
    const info = this.frameLayoutInfo(frame)
    if (!(delta > 0 ? info.canMore : info.canFewer)) return
    if (delta < 0 && layout === 'masonry') for (const o of this.canvas.getObjects()) if (ownerOf(o) === frameId) setItemLayout(o, { column: undefined })
    setFrameColumns(frame, info.columns + delta)
    this.canvas.requestRenderAll()
    this.commit()
  }

  /**
   * The Small, Medium and Large choice of a Rows frame (rules R2, Z3): rows 120, 180 or 240 tall. Medium is
   * stored as nothing. The frame arranges in the same step, one undo step; choosing the size it has does
   * nothing. Only for a Rows frame, under the guards of the layout control.
   */
  chooseRowSize(size: RowSizeChoice) {
    if (!this.layoutTarget()) return
    this.finishEditing()
    const frame = this.layoutTarget()
    if (!frame || arrangedLayoutOf(frame) !== 'rows') return
    const stored = size === 'medium' ? undefined : size
    if (frameRowSizeOf(frame) === stored) return
    setFrameRowSize(frame, stored)
    this.canvas.requestRenderAll()
    this.commit()
  }

  private frameLayoutInfo(frame: FabricObject): FrameLayoutInfo {
    const columns = frameColumnsOf(frame) ?? DEFAULT_COLUMNS
    const rect = layoutFrameOf(frame)
    const fits = rect !== null && shownColumns(rect.width, columns + 1) === columns + 1
    return { layout: frameLayoutOf(frame) ?? null, columns, canFewer: columns > MIN_COLUMNS, canMore: columns < MAX_COLUMNS && fits, ...(arrangedLayoutOf(frame) === 'rows' && { rowSize: frameRowSizeOf(frame) ?? 'medium' }) }
  }

  /** The first caption in back-to-front order is the one that claims the image. */
  private captionFor(image: FabricObject): FabricObject | undefined {
    const id = idOf(image)
    return this.canvas.getObjects().find((o) => this.text.isText(o) && id !== undefined && captionOf(o) === id)
  }

  /** Repair relationships, then place changed pairs or the one caption being edited. */
  private syncCaptions(editedCaption?: FabricObject) {
    const objects = this.canvas.getObjects()
    const captions = objects.filter((o) => this.text.isText(o) && captionOf(o) !== undefined)
    if (captions.length === 0) return
    const images = new Map(objects.filter(isMedia).map((image) => [idOf(image), image]))
    const recorded = editedCaption ? undefined : new Map(this.history.current.objects.map((record) => [record.id, record]))
    // Rule Y49, point 4: whether a picture was in a layout frame in the step recorded; a caption whose
    // picture went in or out (layout turned on or off changes no record of the pair) is placed again.
    const recordedFrames = editedCaption ? undefined : new Map(this.history.current.frames.map((f) => [f.id, f]))
    const wasArranged = (rec: Scene['objects'][number] | undefined) => rec?.frameId !== undefined && arrangedLayout(recordedFrames?.get(rec.frameId)?.layout) !== undefined
    const groups = new Set<ActiveSelection>()
    let changed = false
    for (const caption of captions) {
      const imageId = captionOf(caption)
      const image = images.get(imageId)
      if (!image) {
        setCaption(caption, undefined)
        continue
      }
      images.delete(imageId)
      if (ownerOf(caption) !== ownerOf(image)) setOwner(caption, ownerOf(image))
      if (editedCaption && editedCaption !== caption) continue
      const rec = toRecord(caption)
      const parent = toRecord(image)
      if (rec?.type !== 'text' || !parent || !isMediaRecord(parent)) continue
      // A newly attached caption differs by its attachment fields, or has no prior record.
      if (recorded && valuesEqual(rec, recorded.get(rec.id)) && valuesEqual(parent, recorded.get(parent.id)) && wasArranged(recorded.get(parent.id)) === this.inArrangedFrame(image)) continue
      if (this.positionCaption(caption, image, rec, parent)) {
        changed = true
        if (caption.group instanceof ActiveSelection) groups.add(caption.group)
      }
    }
    for (const group of groups) group.triggerLayout()
    if (changed) this.canvas.requestRenderAll()
  }

  private positionCaption(caption: FabricObject, image: FabricObject, rec: TextRecord, parent: MediaRecord): boolean {
    const bounds = captionImageBounds(parent, imageSizeOf(image))
    const side = captionSideOf(caption)
    const scale = caption.getObjectScaling()
    // Rule R4: a caption that is a tile of a Rows frame is drawn `scale` times its own size, its gap too; the
    // frame gives it its wrap width (`FrameArranger.rowsTile`), so it is only placed here.
    const tile = rec.scale
    const box = { width: rec.width * (tile ?? 1), height: caption.height * scale.y, fontSize: rec.fontSize, ...(tile !== undefined && { scale: tile }) }
    // Rule Y49: while its picture is in a layout frame a caption sits square to it, as one with no snapped
    // place does; the snapped place stays stored and is used again once the picture leaves the frame.
    const position = this.inArrangedFrame(image) ? undefined : rec.captionPosition
    let placement = captionPlacement(bounds, side, box, position)
    if (tile !== undefined) {
      if (rec.angle === 0 && rec.left === placement.left && rec.top === placement.top) return false
      if (rec.angle !== 0) caption.set({ angle: -(caption.group?.getTotalAngle() ?? 0) })
      caption.setXY(new FabricPoint(placement.left, placement.top))
      caption.setCoords()
      return true
    }
    // A single grapheme may require more room than the image. The text box has already
    // measured it using the actual styles. Rewrap before placing a caption above an image.
    const width = Math.max(placement.width / scale.x, this.text.minWidthOf(caption))
    const resized = roundPositive(width * scale.x) !== rec.width
    if (resized) {
      this.text.setWrapWidth(caption, width)
      placement = captionPlacement(bounds, side, { ...box, width: caption.width * scale.x, height: caption.height * scale.y }, position)
    }
    if (!resized && rec.angle === 0 && rec.left === placement.left && rec.top === placement.top) return false
    if (rec.angle !== 0) caption.set({ angle: -(caption.group?.getTotalAngle() ?? 0) })
    caption.setXY(new FabricPoint(placement.left, placement.top))
    caption.setCoords()
    return true
  }

  /** Rebuilds the canvas from records (frames behind content), preserving selection by id. */
  private applyRecords(scene: Scene) {
    this.applying = true
    this.text.resetTransient()
    try {
      const selected = new Set(this.selectedIds())
      this.canvas.discardActiveObject()
      const existing = this.canvas.getObjects()
      if (existing.length) this.canvas.remove(...existing)
      const built: FabricObject[] = scene.frames.map((rec) => this.buildFrame(rec))
      for (const rec of scene.objects) {
        // An old board may still store a blank text: invisible, so not shown. A note card whose file is empty is still the note's place.
        if (rec.type === 'text' && rec.noteFile === undefined && isBlankTextDoc(rec)) continue
        const obj = this.build(rec, (id) => this.assets.get(id))
        if (obj) built.push(obj)
      }
      if (built.length) this.canvas.add(...built)
      const frameIds = new Set(scene.frames.map((f) => f.id))
      const cardIds = new Set(built.flatMap((o) => (isFrame(o) ? [] : [idOf(o) ?? ''])))
      this.wires = pruneWires(scene.wires ?? [], frameIds, cardIds).map((w) => ({ ...w }))
      if (this.selectedWireId && (!this.wires.some((w) => w.id === this.selectedWireId) || selected.size > 0)) {
        this.selectedWireId = null
      }
      this.scene.rebuild() // text proxies take their cards' sizes before a selection is formed
      this.selectByIds(built.filter((o) => selected.has(idOf(o) ?? '')))
    } finally {
      this.applying = false
    }
    this.canvas.requestRenderAll()
  }

  /** A content object for a record: its proxy (the scene layer draws it). */
  private build(rec: Scene['objects'][number], getImage: (assetId: string) => HTMLImageElement | undefined): FabricObject | null {
    return createProxy(rec, getImage)
  }

  /** A frame for a record: its proxy (the scene layer paints its paper). */
  private buildFrame(rec: FrameRecord): FabricObject {
    return createFrameProxy(rec)
  }

  /**
   * Selects exactly these objects. A selection that contains a locked item contains nothing
   * else: locked items are left out of a multi-selection (a single locked item stays
   * selected). Every selection the editor forms goes through here, including the one
   * restored by id after undo and redo.
   */
  private selectByIds(objs: FabricObject[]) {
    if (objs.length > 1) objs = objs.filter((o) => !isLocked(o))
    if (objs.length === 0) return
    if (objs.length === 1) this.canvas.setActiveObject(objs[0] as FabricObject)
    else this.canvas.setActiveObject(new ActiveSelection(objs, { canvas: this.canvas }))
  }

  private selectedIds(): string[] {
    return this.canvas
      .getActiveObjects()
      .map(idOf)
      .filter((id): id is string => id !== undefined)
  }

  /** Every frame as a record, back to front. */
  private frameRecords(): FrameRecord[] {
    const out: FrameRecord[] = []
    for (const o of this.canvas.getObjects()) {
      const rec = toFrameRecord(o)
      if (rec) out.push(rec)
    }
    return out
  }

  /**
   * Rule O4: content that has just been created belongs to the front-most frame its centre is inside,
   * a layout frame judged by its reach (rule Y13) as it stands (`standing`, taken before the content was added).
   */
  private ownerForNew(obj: FabricObject, standing: ReadonlyMap<string, Standing> = this.arranger.standingAll()): string | undefined {
    return ownerAfterManipulation(undefined, centerOf(obj), this.framesByReach(this.frameRecords(), standing), NO_FRAMES)
  }

  /**
   * The front-most frame at a point, when it is a layout frame (judged by its reach as it stands);
   * undefined when that frame is any other or there is none.
   */
  private layoutFrameAt(point: Point, standing: ReadonlyMap<string, Standing>): string | undefined {
    const frames = this.framesByReach(this.frameRecords(), standing)
    const front = ownerAfterManipulation(undefined, point, frames, NO_FRAMES)
    return front !== undefined && standing.has(front) ? front : undefined
  }

  /**
   * The owner after a change that is not a drag (a crop, Fit image): a card of a layout frame keeps it,
   * since only a drag takes a card out (rules Y13, Y25, decision 2); anything else by rule O1 on its
   * centre, a layout frame judged by its reach.
   */
  private ownerAfterEdit(obj: FabricObject): string | undefined {
    if (this.arranger.layoutFrameOfItem(obj)) return ownerOf(obj)
    return ownerAfterManipulation(ownerOf(obj), centerOf(obj), this.framesByReach(this.frameRecords(), this.arranger.standingAll()), NO_FRAMES)
  }

  /** Every frame as ownership judges it now: a layout frame by its reach as it stands (rule Y13). */
  private ownerFrames(): FrameRecord[] {
    return this.framesByReach(this.frameRecords(), this.arranger.standingAll())
  }

  /** Decision 5: whether a selection holds a card of a frame that keeps it arranged. */
  private holdsLayoutCard(objs: readonly FabricObject[]): boolean {
    return objs.some((o) => this.arranger.layoutFrameOfItem(o) !== undefined)
  }

  /** Canvas ids split into the two z-bands, each back to front. */
  private layeredOrder(): { frames: string[]; objects: string[] } {
    const frames: string[] = []
    const objects: string[] = []
    for (const o of this.canvas.getObjects()) (isFrame(o) ? frames : objects).push(idOf(o) ?? '')
    return { frames, objects }
  }

  // ---- state derived from the canvas -----------------------------------------

  private computeSelection(): SelectionInfo | null {
    const objs = this.canvas.getActiveObjects()
    if (objs.length === 0) {
      if (!this.selectedWireId) return null
      const wire = this.wires.find((w) => w.id === this.selectedWireId)
      if (!wire) {
        this.selectedWireId = null
        return null
      }
      const fromFrameName = this.wireEndName(wire.fromFrameId)
      const toFrameName = this.wireEndName(wire.toFrameId)
      if (fromFrameName === undefined || toFrameName === undefined) {
        this.selectedWireId = null
        return null
      }
      return {
        kind: 'wire',
        count: 1,
        fontSize: null,
        frameName: null,
        memberCount: null,
        locked: false,
        layer: { front: false, forward: false, backward: false, back: false },
        layout: null,
        image: null,
        caption: { edit: null, canEdit: false, attached: false, canDetach: false, canMake: false, canStyle: false },
        textHeight: null,
        textPaper: null,
        text: null,
        textBlocks: null,
        textLinks: null,
        note: null,
        frameLayout: null,
        wire: {
          id: wire.id,
          fromFrameId: wire.fromFrameId,
          fromFrameName,
          fromEdge: wire.fromEdge,
          toFrameId: wire.toFrameId,
          toFrameName,
          toEdge: wire.toEdge,
          arrow: wire.arrow === true,
        },
        frameWires: null,
      }
    }
    const ids = new Set(this.selectedIds())
    const order = this.layeredOrder()
    const first = objs[0]
    const single = objs.length === 1 ? first : undefined
    const frame = single && isFrame(single) ? single : undefined
    const frameId = frame ? idOf(frame) : undefined
    const locked = single !== undefined && isLocked(single)
    const layoutItems = this.layoutItems(objs)
    const bounds = layoutItems.length >= 3 ? this.layoutBounds(layoutItems) : []
    const attached = isMedia(single) ? this.captionFor(single) : this.text.isText(single) && captionOf(single) ? single : undefined
    const canDetach = this.captionToDetach(objs) !== undefined
    const styledText = this.standaloneText(single)
    const styled = attached ?? styledText
    let frameWires: FrameWireSummary[] | null = null
    if (frame && frameId) {
      const names = this.frameNamesById()
      frameWires = this.wires.flatMap((w): FrameWireSummary[] => {
        if (w.fromFrameId === frameId) {
          const other = names.get(w.toFrameId)
          return other !== undefined ? [{ id: w.id, direction: 'out', otherFrameId: w.toFrameId, otherFrameName: other, arrow: w.arrow === true }] : []
        }
        if (w.toFrameId === frameId) {
          const other = names.get(w.fromFrameId)
          return other !== undefined ? [{ id: w.id, direction: 'in', otherFrameId: w.fromFrameId, otherFrameName: other, arrow: w.arrow === true }] : []
        }
        return []
      })
    }
    const animatedImage = isImage(single) && this.isAnimatedObject(single) ? this.animatedImageInfo(single) : undefined
    return {
      kind: objs.length > 1 ? 'multiple' : frame ? 'frame' : this.text.isText(single) ? 'text' : isVideo(single) ? 'video' : 'image',
      ...(isVideo(single) && { video: this.videoInfo(single) }),
      ...(animatedImage && { animatedImage }),
      count: objs.length,
      fontSize: this.text.isText(single) ? Math.max(MIN_SELECTION_FONT, Math.round(this.text.fontSizeOf(single) * 10) / 10) : null,
      frameName: frame ? (frameNameOf(frame) ?? '') : null,
      ...(frame && frameFillOf(frame) && { frameFill: frameFillOf(frame) }),
      memberCount: frame ? this.canvas.getObjects().filter((o) => ownerOf(o) === frameId).length : null,
      locked,
      layer: {
        front: !locked && canReorderLayered(order, ids, 'front'),
        forward: !locked && canReorderLayered(order, ids, 'forward'),
        backward: !locked && canReorderLayered(order, ids, 'backward'),
        back: !locked && canReorderLayered(order, ids, 'back'),
      },
      // Decision 5: align and distribute are off for a selection that holds a card of a layout frame.
      layout: layoutItems.length < 2 || this.holdsLayoutCard(objs) ? null : { spaceX: layoutOffsets(bounds, 'space-x') !== null, spaceY: layoutOffsets(bounds, 'space-y') !== null },
      image: isImage(single) ? this.imageInfo(single, locked) : null,
      caption: {
        edit: isMedia(single) ? (attached ? 'edit' : 'add') : null,
        canEdit: isMedia(single) && !locked && !(attached && isLocked(attached)),
        attached: attached !== undefined,
        canDetach,
        canMake: this.captionPair(objs) !== undefined,
        canStyle: canDetach || (styledText !== undefined && !locked),
        background: (styled ? this.text.backgroundOf(styled) : undefined) || undefined,
      },
      textHeight: this.text.isText(single) ? (this.text.hasFixedHeight(single) ? 'fixed' : 'auto') : null,
      textPaper: this.text.isText(single) ? this.text.hasPaper(single) : null,
      text: this.text.isText(single) ? this.text.formatInfo(single) : null,
      textBlocks: this.text.isText(single) ? this.text.blockInfo(single) : null,
      // T4: a note's file keeps no links to frames, so a note card has no Link to frame….
      textLinks: this.text.isText(single) && textDataOf(single)?.noteFile === undefined ? this.text.linkInfo(single) : null,
      wire: null,
      frameWires,
      frameLayout: frame ? this.frameLayoutInfo(frame) : null,
      note: this.noteSelection(single, locked),
    }
  }

  /** The name a wire's end goes by in the selection panel: a frame's name, or a card's (X3). */
  private wireEndName(id: string): string | undefined {
    const o = this.canvas.getObjects().find((x) => idOf(x) === id)
    if (!o) return undefined
    if (isFrame(o)) return frameNameOf(o) ?? ''
    const rec = toRecord(o)
    if (!rec) return undefined
    if (!isMediaRecord(rec)) return cardNameOf(rec)
    const caption = this.captionFor(o)
    const words = caption ? toRecord(caption) : undefined
    return cardNameOf(rec, words?.type === 'text' && !isBlankTextDoc(words) ? cardNameOf(words) : undefined)
  }

  private frameNamesById(): Map<string, string> {
    const names = new Map<string, string>()
    for (const o of this.canvas.getObjects()) {
      if (!isFrame(o)) continue
      const id = idOf(o)
      if (id) names.set(id, frameNameOf(o) ?? '')
    }
    return names
  }

  // ---- video playback and poster editing ---------------------------------------------------------

  private videoInteractionBlocked() {
    return !this.live || this.busy || !!this.pan || this.state.handActive || this.state.editingText || this.state.cropping
  }

  private isAnimatedObject(obj: FabricObject | null | undefined): obj is FabricObject {
    if (!isImage(obj)) return false
    const rec = toRecord(obj)
    return rec?.type === 'image' && this.scene.isAnimatedAsset(rec.assetId)
  }

  private animatedImageInfo(obj: FabricObject): SelectionInfo['animatedImage'] {
    const id = idOf(obj)
    const rec = toRecord(obj)
    if (!id || rec?.type !== 'image' || !this.scene.isAnimatedAsset(rec.assetId)) return undefined
    return { id, playing: this.scene.isAnimatedPlaying(id), label: this.scene.animatedLabel(rec.assetId) }
  }

  private isPlayableObject(obj: FabricObject | null | undefined): obj is FabricObject {
    return isVideo(obj) || this.isAnimatedObject(obj)
  }

  private videoOverlayBox(): VideoOverlayBox | null {
    if (this.videoInteractionBlocked()) {
      this.dropVideoHover()
      return null
    }
    const hovered = this.hoveredVideo ? this.objectById(this.hoveredVideo) : undefined
    if (this.hoveredVideo && !this.isPlayableObject(hovered)) this.dropVideoHover()
    const obj = hovered ?? this.canvas.getActiveObject()
    if (!this.isPlayableObject(obj)) return null
    const animated = !isVideo(obj)
    const box = this.cardOutline(obj)
    const view = this.state.canvasSize
    const host = this.host.getBoundingClientRect()
    let bottomLimit = view.height
    const toolbar = document.querySelector('.floating.toolbar')
    if (toolbar && !toolbar.closest('.float-panel')) {
      const r = toolbar.getBoundingClientRect()
      if (r.width > r.height && r.height > 0 && r.left < host.left + box.left + box.width && r.right > host.left + box.left) {
        bottomLimit = Math.min(bottomLimit, Math.max(0, r.top - host.top))
      }
    }
    const left = Math.max(0, box.left)
    const right = Math.min(view.width, box.left + box.width)
    const top = Math.max(0, box.top)
    const bottom = Math.min(bottomLimit, box.top + box.height)
    const width = right - left
    const height = bottom - top
    if (width < (animated ? 56 : 90) || height < 44) return null
    if (animated) {
      const id = idOf(obj)!
      const rec = toRecord(obj)
      const label = rec?.type === 'image' ? this.scene.animatedLabel(rec.assetId) : 'GIF'
      return { kind: 'animated', id, left, top, width, height, label, playing: this.scene.isAnimatedPlaying(id), locked: isLocked(obj) }
    }
    const { durationSec, trimStartSec, trimEndSec } = videoDataOf(obj)!
    return { kind: 'video', id: idOf(obj)!, left, top, width, height, durationSec, trimStartSec, trimEndSec, locked: isLocked(obj) }
  }

  private dropVideoHover() {
    clearTimeout(this.videoLeaveTimer)
    this.videoLeaveTimer = undefined
    this.overVideoOverlay = false
    this.hoveredVideo = null
    this.videoPool.setHover(null)
  }

  private clearVideoHover() {
    this.dropVideoHover()
    if (this.state.videoOverlay) this.setState({})
  }

  // Give the pointer time to cross from Fabric to the scrub bar, which lives outside its canvas.
  private leaveVideo() {
    if (!this.hoveredVideo || this.overVideoOverlay || this.videoLeaveTimer !== undefined) return
    this.videoLeaveTimer = setTimeout(() => this.clearVideoHover(), 120)
  }

  setVideoHover(id: string | null): void {
    if (this.disposed || (id === null && this.overVideoOverlay)) return
    clearTimeout(this.videoLeaveTimer)
    this.videoLeaveTimer = undefined
    if (id === this.hoveredVideo) return
    const obj = id ? this.objectById(id) : undefined
    if (id && (this.videoInteractionBlocked() || !this.isPlayableObject(obj))) return
    this.hoveredVideo = id
    this.videoPool.setHover(isVideo(obj) ? id : null)
    this.setState({})
  }

  setVideoOverlayHover(hovering: boolean): void {
    this.overVideoOverlay = hovering
    if (hovering) {
      clearTimeout(this.videoLeaveTimer)
      this.videoLeaveTimer = undefined
    } else this.leaveVideo()
  }

  videoPlayback(id: string): VideoPlaybackSnapshot { return this.videoPool.snapshot(id) }
  subscribeVideoPlayback(cb: () => void): () => void { return this.videoPool.subscribe(cb) }
  toggleVideoPlay(id: string): void {
    if (this.isAnimatedObject(this.objectById(id))) {
      this.scene.toggleAnimatedPlay(id)
      this.setState({ selection: this.computeSelection() })
      return
    }
    this.videoPool.togglePlay(id)
  }
  toggleVideoMute(id: string): void { this.videoPool.toggleMute(id) }
  seekVideo(id: string, sec: number): void { this.videoPool.seek(id, sec) }

  private editableVideo(): FabricObject | undefined {
    if (!this.editable || this.busy || this.crop || this.pan || this.state.editingText) return
    const obj = this.canvas.getActiveObject()
    return isVideo(obj) && !isLocked(obj) ? obj : undefined
  }

  private changeVideo(patch: Partial<VideoData>) {
    const obj = this.editableVideo()
    if (!obj) return
    const data = videoDataOf(obj)!
    setVideoData(obj, { ...data, ...patch })
    if (valuesEqual(data, videoDataOf(obj))) return
    this.scene.syncVideo(obj)
    this.canvas.requestRenderAll()
    this.commit()
  }

  setVideoLoop(loop: boolean): void {
    this.changeVideo({ loop: loop ? undefined : false })
  }

  setVideoMuted(muted: boolean): void {
    const obj = this.editableVideo()
    if (!obj) return
    this.changeVideo({ muted: muted ? undefined : false })
    const id = idOf(obj)!
    if (this.videoPlayback(id).muted !== muted) this.videoPool.toggleMute(id)
  }

  setVideoTrim(trim: { start?: number; end?: number } | null): void {
    const data = videoDataOf(this.editableVideo())
    if (!data) return
    const duration = data.durationSec ?? Infinity
    if (trim?.start !== undefined && !Number.isFinite(trim.start)) return
    if (trim?.end !== undefined && !Number.isFinite(trim.end)) return
    const start = Math.max(0, trim?.start ?? 0)
    const end = Math.min(duration, trim?.end ?? duration)
    if (start >= end) return
    this.changeVideo({ trimStartSec: start || undefined, trimEndSec: end < duration ? end : undefined })
  }

  async captureVideoPoster(): Promise<boolean> {
    const obj = this.editableVideo()
    if (!obj) return false
    const data = videoDataOf(obj)!
    const src = this.assets.videoUrl(data.assetId)
    if (!src) return false
    const id = idOf(obj)!
    const name = this.videoInfo(obj).name
    const player = this.videoPool.videoElement(id)
    const ready = player && player.readyState >= 2 && !player.seeking
    const time = ready ? player.currentTime : Math.max(data.trimStartSec ?? 0, this.videoPlayback(id).currentTime)
    const current = () => this.editableVideo() === obj && videoDataOf(obj) === data
    try {
      const poster = ready ? await frameAsset(player, name, 'poster', 1280)
        : await capturePosterAt(src, name, time, this.videoLifetime.signal)
      if (!current()) return false
      await this.assets.load(poster)
      if (!current()) return false
      // Keep the card's original box even on an older board sized from a fallback poster.
      this.changeVideo({ posterAssetId: poster.id, posterTimeSec: time, sourceWidth: obj.width, sourceHeight: obj.height })
      return true
    } catch {
      if (current()) this.notify('error', `Could not capture a frame from ${name}.`)
      return false
    }
  }

  private videoInfo(obj: FabricObject): VideoSelectionInfo {
    const data = videoDataOf(obj)!
    const { assetId, durationSec, sourceWidth, sourceHeight, trimStartSec, trimEndSec, posterTimeSec } = data
    return {
      id: idOf(obj)!, assetId, name: this.assets.bytes(assetId)?.name.trim() || 'Video',
      durationSec, sourceWidth, sourceHeight, trimStartSec, trimEndSec, posterTimeSec,
      loop: data.loop !== false, muted: data.muted !== false, hasPoster: !!data.posterAssetId,
    }
  }

  private imageInfo(img: FabricObject, locked: boolean): SelectionInfo['image'] {
    const rec = toRecord(img)
    if (rec?.type !== 'image') return null
    // While cropping the image is shown whole; it counts as cropped if the crop the session began with was.
    if (this.crop?.target === img) return { cropped: !isWholeImage(this.crop.start, this.crop.size), canFit: false, canFill: false }
    if (locked || this.crop) return { cropped: rec.crop !== undefined, canFit: false, canFill: false }
    const size = imageSizeOf(img)
    const changes = (next: ImageRecord) => !sceneEqual({ frames: [], objects: [rec] }, { frames: [], objects: [next] })
    return { cropped: rec.crop !== undefined, canFit: changes(fitRecord(rec, size)), canFill: changes(fillRecord(rec, size)) }
  }

  /**
   * Refreshes only the selection info, and only tells React when it really changed: the caret
   * moving inside a text being edited fires often, mostly without changing what the
   * formatting controls show.
   */
  private syncSelection() {
    const selection = this.computeSelection()
    if (JSON.stringify(selection) === JSON.stringify(this.state.selection)) return
    this.setState({ selection })
  }

  private syncState() {
    this.applyLayoutHandles()
    const active = this.canvas.getActiveObject()
    const wasEditing = this.state.editingText
    const wasCropping = this.state.cropping
    const editingText = this.text.isEditing(active)
    const cropping = this.crop !== null
    if ((!wasEditing && editingText) || (!wasCropping && cropping) || this.selectedWireId !== this.lastSelectedWireId) {
      this.selectionEpoch++
      this.lastSelectedWireId = this.selectedWireId
    }
    // While a text is edited, Undo and Redo step that edit (Owner Decision 11).
    const edit = this.text.editHistory()
    this.setState({
      selection: this.computeSelection(),
      objectCount: this.canvas.getObjects().length,
      layers: computeLayers(this.canvas.getObjects(), this.canvas.getActiveObjects(), (id) => this.assets.bytes(id)?.name, this.state.layers),
      frameDestinations: this.frameDestinations(),
      // An open crop that differs from where it began can be undone too: Undo applies it, then undoes it.
      canUndo: edit ? edit.canUndo : this.history.canUndo || (this.crop !== null && !sameCrop(storedCrop(this.crop.rect, this.crop.size), storedCrop(this.crop.start, this.crop.size))),
      canRedo: edit ? edit.canRedo : this.history.canRedo,
      editingText,
      cropping,
    })
    if (((wasEditing && !editingText) || (wasCropping && !cropping)) && this.stagedImports.length > 0 && !this.gesture && !this.isPasteEditBlocked()) {
      this.queueIdle()
    }
    // T31, T32: the rows follow the board, once nothing is in the middle of happening.
    this.pending?.refresh()
    if (this.refusedAccepts.length > 0) queueMicrotask(() => this.settleRefusedAccepts())
  }

  // ---- canvas events -----------------------------------------------------------

  /** A read-only view of what the canvas currently draws. No Fabric objects escape. */
  getFeedbackSnapshot() {
    return this.feedback.snapshot()
  }

  canChangeCaptionSnap() {
    return !this.busy
  }

  previewFileDrop(at?: { clientX: number; clientY: number }) {
    if (!at || !this.editable || this.busy || !this.getPrefs().feedback) {
      if (this.feedback.clearDrop()) this.canvas.requestRenderAll()
      return
    }
    const rect = this.host.getBoundingClientRect()
    this.feedback.showDrop(screenToScene(this.getViewport(), { x: at.clientX - rect.left, y: at.clientY - rect.top }), this.ownerFrames())
    this.canvas.requestRenderAll()
  }

  private clearFeedback() {
    if (this.feedback.clear() && !this.disposed) this.canvas.requestRenderAll()
  }

  private bindCanvasEvents() {
    const c = this.canvas
    const onSelection = () => {
      if (!this.applying) this.selectionEpoch++
      const active = c.getActiveObject()
      if (active && this.selectedWireId !== null) this.selectedWireId = null
      if (active instanceof ActiveSelection) {
        // Frames have no angle, so a selection that contains one cannot be rotated. A
        // content-only selection can. (Set both ways: Shift-click changes a selection in place.)
        const hasFrame = active.getObjects().some(isFrame)
        active.setControlsVisibility({ ml: false, mr: false, mt: false, mb: false, mtr: !hasFrame })
        active.set({
          borderColor: this.accent,
          cornerColor: '#ffffff',
          cornerStrokeColor: this.accent,
          cornerStyle: 'rect',
          cornerSize: 9,
          transparentCorners: false,
          borderScaleFactor: 1.5,
          lockScalingFlip: true,
          lockRotation: hasFrame,
        })
      }
      // A selection that already was rotated when a frame joined it (Shift-click) would keep
      // its turned box, with rotation now locked. Re-form it upright; nothing on the board
      // moves, the members keep their own angles. After Fabric's own handling has returned.
      if (active instanceof ActiveSelection && active.angle !== 0 && active.getObjects().some(isFrame)) {
        queueMicrotask(() => {
          if (this.disposed || this.gesture || c.getActiveObject() !== active || c._currentTransform) return
          const members = active.getObjects().slice()
          c.discardActiveObject()
          this.selectByIds(members)
          c.requestRenderAll()
        })
      }
      // A selection that contains a locked item contains nothing else. Fabric's own paths never
      // add one (a locked item is not selectable, and FrameCanvas refuses Shift-click on a
      // locked selection) and the editor's go through selectByIds, so this only guards against
      // a path missed: such a selection is formed again without its locked members.
      if (active instanceof ActiveSelection && active.getObjects().some(isLocked)) {
        queueMicrotask(() => {
          if (this.disposed || this.gesture || c.getActiveObject() !== active || c._currentTransform) return
          const members = active.getObjects().slice()
          c.discardActiveObject()
          this.selectByIds(members)
          c.requestRenderAll()
        })
      }
      // A frame on its own is a container and resizes freely; everything else, including any
      // multi-selection, scales proportionally.
      c.uniformScaling = !(!!active && !(active instanceof ActiveSelection) && isFrame(active))
      this.syncState()
    }
    c.on('selection:created', onSelection)
    c.on('selection:updated', onSelection)
    c.on('selection:cleared', onSelection)

    // A press on an object (Fabric fires this for every such press, moved or not).
    c.on('before:transform', ({ transform }) => {
      if (!this.editable) return
      const target = transform.target
      // Caret and text-selection presses inside an editing textbox stay on the text path.
      if (this.text.isEditing(target)) return
      this.clearFeedback()
      // Rule L1: every layout frame as it stands now, against which a drop and its reach are judged.
      const g: Gesture = { id: ++this.gestureSeq, kind: 'transform', base: this.snapshot(), transform, standing: this.arranger.standingAll() }
      if (transform.action === 'drag') g.carry = this.collectFollowers(target)
      else {
        // Rules H1 to H3: a card's side handle in a Masonry or Grid frame only reports the pointer. Fabric
        // neither scales nor re-wraps the card; it fires the event its own handle would, and the frame is
        // drawn as letting go would leave it.
        const span = this.spanPullOf(target, transform.corner, g.standing!)
        if (span) {
          g.span = span
          const report: TransformActionHandler = () => true
          transform.actionHandler = controlsUtils.wrapWithFireEvent(isMedia(target) ? 'scaling' : 'resizing', report)
        }
      }
      this.gesture = g
      if (transform.action === 'drag') this.feedback.edgePan.start(transform)
    })

    let lastSnapMove: Event | undefined
    const previewTransform = ({ e, transform }: { e: Event; transform: Transform }) => {
      const g = this.gesture
      if (g?.kind !== 'transform' || g.transform !== transform) return
      if (g.span) {
        this.pullSpan(g, g.span, e as TPointerEvent)
        return
      }
      if (!(e instanceof MouseEvent)) return
      const prefs = this.getPrefs()
      if (transform.action === 'drag') {
        lastSnapMove = e
        this.previewDrag(g, transform, e)
      }
      if (prefs.feedback) this.feedback.updateTransform(g.base, transform, c.getObjects(), g.carry?.followers ?? [], () => sceneEqual(this.snapshot(), g.base), reachesOf(g.standing))
    }
    // Unselected frame members and captions follow by the same delta.
    c.on('object:moving', (event) => {
      const { transform } = event
      const g = this.gesture
      if (g?.kind === 'transform' && g.carry && g.transform === transform) this.placeFollowers(g.carry, transform.target)
      previewTransform(event)
    })
    const previewResize = (event: { e: Event; transform: Transform }) => {
      const image = event.transform.target
      if (this.gesture?.transform === event.transform && isMedia(image) && !this.gesture.span) {
        const caption = this.captionFor(image)
        const record = caption && toRecord(caption)
        const parent = toRecord(image)
        if (caption && record?.type === 'text' && record.captionPosition !== undefined && parent && isMediaRecord(parent)) {
          this.positionCaption(caption, image, record, parent)
        }
      }
      previewTransform(event)
    }
    c.on('object:scaling', previewResize)
    c.on('object:rotating', previewResize)
    c.on('object:resizing', previewTransform)

    // The Frame tool: a primary press starts drawing a frame. Only facts are recorded here.
    c.on('mouse:down', (opt) => {
      if (!this.editable || this.state.tool !== 'frame' || this.state.handActive || !isPrimary(opt.e)) return
      const p = c.getScenePoint(opt.e)
      const start = { x: p.x, y: p.y }
      this.gesture = { id: ++this.gestureSeq, kind: 'draft', base: this.snapshot(), draft: { start, end: start } }
    })
    // The Text tool: a primary press on empty canvas (or a frame's click-through interior)
    // starts dragging out a text box. A press on an object, or on a frame's label or outline,
    // is Fabric's as before (it has a target). A plain click is this draft too, settled as a
    // default box. In Select mode on empty canvas, remembers a press on a visual wire so a
    // plain click selects it without blocking marquee drags. Only facts are recorded here.
    c.on('mouse:down', (opt) => {
      this.wireClickCandidate = null
      if (!this.editable || this.gesture || this.state.handActive || !isPrimary(opt.e) || opt.target) return
      if (this.state.tool === 'text') {
        const p = c.getScenePoint(opt.e)
        const start = { x: p.x, y: p.y }
        this.gesture = { id: ++this.gestureSeq, kind: 'draft', base: this.snapshot(), draft: { start, end: start, tool: 'text' } }
        return
      }
      if (this.state.tool === 'select' && opt.e instanceof MouseEvent) {
        const vp = this.viewportPointOf(opt.e)
        const wireId = this.hitWireAt(vp)
        if (wireId) {
          this.wireClickCandidate = { wireId, x: opt.e.clientX, y: opt.e.clientY }
        } else if (this.selectedWireId !== null) {
          this.selectedWireId = null
          c.requestRenderAll()
          this.syncState()
        }
      }
    })
    c.on('mouse:out', () => this.leaveVideo())
    c.on('mouse:move', (opt) => {
      if (this.isPlayableObject(opt.target) && !this.primaryDown && !opt.transform) this.setVideoHover(idOf(opt.target) ?? null)
      else this.leaveVideo()
      const g = this.gesture
      if (g?.kind === 'transform' && g.transform?.action === 'drag') {
        this.feedback.edgePan.update(opt.e, this.getPrefs().feedback)
        // A modifier can change without a Fabric object:moving event.
        if (this.getPrefs().captionSnap && g.transform.actionPerformed && opt.e !== lastSnapMove) {
          previewTransform({ e: opt.e, transform: g.transform })
          c.requestRenderAll()
        }
      }
      if (g?.kind !== 'draft' || !g.draft) return
      const p = c.getScenePoint(opt.e)
      g.draft.end = { x: p.x, y: p.y }
      c.draft = rectFromDrag(g.draft.start, g.draft.end) // drawing only; nothing on the board changes
      c.requestRenderAll()
    })

    c.on('object:modified', ({ e, target, transform }) => {
      if (this.applying || !this.editable) return
      const g = this.gesture
      if (g) {
        // Only the release of this gesture's own transform settles it, and only once.
        if (transform !== undefined && transform === g.transform && g.kind === 'transform') {
          const snap = this.feedback.captionSnap
          if (snap && this.getPrefs().captionSnap && e && !suppressesSnap(e)) g.captionSnap = snap
          if (e && typeof (e as MouseEvent).clientX === 'number') {
            const at = this.canvas.getScenePoint(e)
            g.release = { x: at.x, y: at.y }
          }
          g.kind = 'settling'
          const id = g.id
          queueMicrotask(() => this.settle(id))
        }
        return
      }
      // No gesture: a text left its edit with changes, or an editing textbox was resized by
      // a handle. (Fabric 7.4 hides an editing textbox's handles, so the second case is not
      // reachable today; the limit is applied anyway so that it can never bypass it.)
      if (this.text.isText(target)) {
        if (transform && isScaleAction(transform)) this.limitScale(transform, [], [{ fontSize: this.text.fontSizeOf(target) }])
        this.text.normalizeScale(target)
      }
      this.commit()
    })

    this.text.bindCanvasEvents()

    // Double-clicking a frame's label (or outline) is "rename": the UI puts the cursor in the
    // name field. Deferred, like everything else that follows from a canvas event.
    c.on('mouse:dblclick', (opt) => {
      const target = opt.target
      if (!this.editable || this.busy || this.crop || !target) return
      // Double-clicking a text's bottom handle is Auto height: it grows with its words again.
      if (this.text.isText(target) && !isLocked(target) && !this.text.isEditing(target) && c.getActiveObject() === target && this.handleUnder(target, opt.e) === 'mb') {
        queueMicrotask(() => {
          if (this.editable && !this.busy && c.getActiveObject() === target) this.text.clearHeight()
        })
        return
      }
      if (isFrame(target)) {
        queueMicrotask(() => {
          if (this.editable && !this.busy && c.getActiveObject() === target) this.frameRenamer?.()
        })
        return
      }
      // Double-clicking an unlocked image with the Select tool opens crop mode. (A locked image
      // is never the target: the double-click falls through to what is beneath it.) Not when
      // the double-click began with the press that applied a crop.
      if (!isImage(target) || isLocked(target) || this.state.tool !== 'select' || this.state.handActive || this.dblClickAfterCrop) return
      queueMicrotask(() => {
        if (this.editable && !this.busy && !this.crop && c.getActiveObject() === target) this.startCrop()
      })
    })

    // Crop mode: the whole image dimmed outside the crop rectangle, the box and its handles.
    c.on('after:render', ({ ctx }) => {
      if (ctx !== c.getContext()) return
      this.renderLabels()
      this.renderNoteBadges()
      this.renderPending() // T38: the marks follow pan and zoom in the same frame
      this.feedback.draw(ctx, c.getObjects(), c.viewportTransform)
      const s = this.crop
      if (!s) return
      drawCropOverlay(ctx, cropOverlay(s.full, s.size, s.rect, c.viewportTransform), c.getRetinaScaling(), this.accent)
    })

    c.on('mouse:up:before', ({ e }) => {
      if (e instanceof MouseEvent && isPrimary(e)) this.feedback.edgePan.stop(e)
    })
    c.on('mouse:up', (opt) => {
      if (!isPrimary(opt.e)) return // other buttons never start, finish or clear anything
      const candidate = this.wireClickCandidate
      this.wireClickCandidate = null
      const g = this.gesture
      if (g?.kind !== 'settling') this.clearFeedback()
      if (g?.kind === 'transform') {
        // A press that never moved: Fabric fired no `object:modified`. Nothing changed, so
        // nothing is normalized, reconciled, recorded or saved.
        this.gesture = null
      } else if (g?.kind === 'draft' && g.draft) {
        const end = c.getScenePoint(opt.e)
        g.draft.end = { x: end.x, y: end.y }
        g.kind = 'settling'
        const id = g.id
        queueMicrotask(() => this.settle(id))
      } else if (
        candidate &&
        !g &&
        opt.e instanceof MouseEvent &&
        Math.hypot(opt.e.clientX - candidate.x, opt.e.clientY - candidate.y) < DRAFT_CLICK_SLOP &&
        c.getActiveObjects().length === 0
      ) {
        this.selectedWireId = candidate.wireId
        c.requestRenderAll()
        this.syncState()
      }
      this.queueIdle()
    })
  }

  /**
   * Who a new wheel gesture belongs to (`pickWheelOwner`): the facts at the pointer.
   *
   * The board is free when no mouse button is held, anywhere (the wheel event's own `buttons`, so no
   * remembered state can get stuck: a button released outside the window is not held any more): a
   * marquee, a move, a handle, a rotation, a frame or text box being drawn, a press that has not
   * moved yet, the right or middle button, a layer row. One exception, decided from this event alone
   * (nothing is remembered about where a press began, and nothing is read from the page): with only
   * the primary button held and the pointer over the text being edited, the ordinary rule applies, so
   * that text can scroll while words are selected in it (or while its scroll thumb is held). Nor may a gesture still be settling, a pan
   * (middle button, Space or the hand tool) or crop mode be open, or the hand tool or Space be in
   * effect (a read-only board, whose only tool is the hand, still lets a long text be read).
   *
   * The front-most object whose box holds the pointer counts (`boxHolds`, in the object's own
   * coordinates, so a turned box is a rectangle), locked or not, and so does a locked frame's label or
   * outline: scrolling stores nothing, and a locked thing in front still covers the text.
   */
  private wheelOwner(e: WheelEvent): WheelOwner {
    const c = this.canvas
    const p = c.getScenePoint(e)
    const objects = c.getObjects()
    const front = this.frontObjectAt(p)
    const edited = this.text.editedTarget()
    const selecting = e.buttons === 1 && edited !== null && front === edited
    const held = e.buttons !== 0 && !selecting
    const free = !held && !this.gesture && !this.pan && !this.crop && !this.spaceHeld && !(this.editable && this.state.tool === 'hand')
    if (!free) return CANVAS_OWNER
    const id = front && idOf(front)
    return pickWheelOwner({
      free,
      shiftKey: e.shiftKey,
      deltaX: e.deltaX,
      deltaY: e.deltaY,
      frameOverlay: !!c.frameOverlayAt(objects, p, true),
      front: id ? { id, scroll: this.text.isText(front) ? this.scene.layer.scrollOf(id) : null } : null,
    })
  }

  /** The front-most visible object whose box holds a scene point (`boxHolds`, in the object's own coordinates), locked or not. */
  private frontObjectAt(p: Point): FabricObject | undefined {
    const objects = this.canvas.getObjects()
    for (let i = objects.length - 1; i >= 0; i--) {
      const o = objects[i]!
      if (o.visible && boxHolds(o.calcTransformMatrix(), o.width, o.height, p)) return o
    }
    return undefined
  }

  /**
   * Nothing lies over `obj` at a mouse event: it is the front-most object there, locked ones counted,
   * and no frame's label or outline is there, a locked frame's included. A press goes through a locked
   * thing to what lies beneath, but words under one are hidden: a link there is not followed by a click
   * (owner decision, 2026-11-28).
   */
  private uncoveredAt(obj: FabricObject, e: MouseEvent): boolean {
    const c = this.canvas
    const p = c.getScenePoint(e)
    return this.frontObjectAt(p) === obj && !c.frameOverlayAt(c.getObjects(), p, true)
  }

  /** The handle of a selected object under a pointer event (`'mb'`, `'tl'`...), or undefined. */
  private handleUnder(obj: FabricObject, e: Event): string | undefined {
    if (!(e instanceof MouseEvent) || typeof obj.findControl !== 'function') return undefined
    return obj.findControl(this.canvas.getViewportPoint(e))?.key
  }

  // ---- gestures ----------------------------------------------------------------------

  /**
   * Finishes a performed gesture. Runs in a microtask queued from `object:modified` (or
   * from the release that ends a frame draft), i.e. after Fabric has finished its own
   * mouse-up handling, so dissolving and re-forming a selection here cannot re-enter
   * Fabric's transform finalization.
   */
  private settle(id: number) {
    const g = this.gesture
    if (!g || g.id !== id) return // cancelled or replaced since it was queued
    this.clearFeedback()
    if (!this.editable) {
      this.gesture = null
      return
    }
    try {
      if (g.draft) this.settleDraft(g.draft)
      else if (g.wire) this.settleWire(g.wire)
      else if (g.transform) this.settleTransform(g, g.transform)
    } finally {
      // Whatever happened, the gesture is over: the board must never stay busy.
      this.gesture = null
      this.canvas.requestRenderAll()
      this.commit()
      this.idle()
    }
  }

  /** The Frame tool's release: one new frame, selected, and back to the Select tool. A new frame owns nothing (rule O5). */
  private settleDraft(draft: { start: Point; end: Point; tool?: 'text' }) {
    if (draft.tool === 'text') return this.settleTextDraft(draft)
    this.canvas.draft = null
    const { start, end } = draft
    const zoom = this.getViewport().zoom
    const dragged = Math.hypot(end.x - start.x, end.y - start.y) * zoom >= DRAFT_CLICK_SLOP
    let box: Box
    if (dragged) {
      // At least the minimum size, growing away from the press point in the drag's direction.
      const width = Math.max(Math.abs(end.x - start.x), MIN_FRAME_SIZE)
      const height = Math.max(Math.abs(end.y - start.y), MIN_FRAME_SIZE)
      box = { left: end.x < start.x ? start.x - width : start.x, top: end.y < start.y ? start.y - height : start.y, width, height }
    } else {
      // A plain click: a default frame of a fixed size on screen, its corner at the click.
      box = { left: start.x, top: start.y, width: DEFAULT_FRAME_SCREEN.width / zoom, height: DEFAULT_FRAME_SCREEN.height / zoom }
    }
    this.switchTool('select') // the tool is single-use
    this.insertFrame(box)
  }

  /**
   * The Text tool's release: one new, blank text being edited, and back to the Select tool.
   * Dragged (at least the slop long, in screen pixels): the box takes the drag's smaller x and
   * y, its width and a minimum height, as long as the drag is at least `MIN_TEXT_DRAG_EMS`
   * font sizes wide. A click, a shorter drag or a narrower one: the default
   * box with its top-left at the press point (see `addTextAt`). An image import that
   * finished during the drag is added first, as its own step, because adding it ends any edit
   * and would discard the new text while it is still blank.
   */
  private settleTextDraft(draft: { start: Point; end: Point }) {
    this.canvas.draft = null
    const { start, end } = draft
    const dragged = Math.hypot(end.x - start.x, end.y - start.y) * this.getViewport().zoom >= DRAFT_CLICK_SLOP
    this.gesture = null
    this.idle()
    this.addTextAt(start, 'top-left', dragged ? end : undefined)
  }

  /** Adds a frame in front of every other frame and behind all content, and selects it. */
  private insertFrame(box: Box): FabricObject {
    const frames = this.frameRecords()
    const obj = this.buildFrame({
      id: newId(),
      name: nextFrameName(frames.map((f) => f.name)),
      left: round(box.left),
      top: round(box.top),
      width: roundPositive(box.width),
      height: roundPositive(box.height),
    })
    this.canvas.insertAt(frames.length, obj)
    this.canvas.discardActiveObject()
    this.canvas.setActiveObject(obj)
    this.canvas.requestRenderAll()
    return obj
  }

  /** A performed transform: followers, the scale limit with folding and baking, then ownership. */
  private settleTransform(g: Gesture, transform: Transform) {
    if (g.span) return this.settleSpan(g, g.span) // rule H6: a side handle sets a span, and nothing else
    // Rules D2, D5: the frames go back as they stood and the release arranges them where the preview drew them.
    this.showLayoutPreview(g, null)
    const target = transform.target
    // Taken before anything is dissolved: these objects are "the transformed set".
    const members = target instanceof ActiveSelection ? target.getObjects().slice() : [target]
    if (g.carry) this.placeFollowers(g.carry, target)
    this.settleScale(g.base, transform, members)
    if (isScaleAction(transform)) this.keepLayoutCards(g, members)
    if (g.captionSnap && this.getPrefs().captionSnap && this.text.isText(target)) {
      members[0] = this.attachSnappedCaption(target, g.captionSnap)
    } else this.detachTransformedCaptions(g.base, members)
    this.applyOwnership(g.base, members, g.standing, transform.action === 'drag' ? (g.release ?? centerOf(target)) : undefined)
  }

  /**
   * Rules Y30, Y21: a scaled selection leaves the cards of layout frames in it (and their captions) as
   * they were: letter size, fixed height, crop, shape and place. The frame then puts them where they go;
   * loose things in the selection keep their new size.
   */
  private keepLayoutCards(g: Gesture, members: readonly FabricObject[]) {
    const before = new Map(g.base.objects.map((rec) => [rec.id, rec]))
    const kept = members.filter((m) => {
      const rec = isFrame(m) ? undefined : before.get(idOf(m) ?? '')
      return rec?.frameId !== undefined && g.standing?.has(rec.frameId) === true
    })
    if (kept.length === 0) return
    const active = this.canvas.getActiveObject()
    const regroup = active instanceof ActiveSelection ? active.getObjects().slice() : null
    const epoch = this.selectionEpoch
    if (regroup) this.canvas.discardActiveObject() // members take their absolute places first
    for (const m of kept) this.restoreCard(m, before.get(idOf(m) ?? '')!)
    if (regroup) {
      this.selectByIds(regroup)
      this.selectionEpoch = epoch
    }
  }

  private attachSnappedCaption(text: FabricObject, snap: CaptionSnapPreview): FabricObject {
    let target = text
    const drawn = this.text.drawnCaptionOf(text) // the text itself when it already wraps as a caption does
    if (!drawn) return text
    if (drawn !== text) {
      const index = this.canvas.getObjects().indexOf(text)
      this.canvas.discardActiveObject()
      this.canvas.remove(text)
      this.canvas.insertAt(index, drawn)
      this.canvas.setActiveObject(drawn)
      target = drawn
    }
    setCaption(target, snap.imageId, storedSnapSide(snap.side), snap.position)
    return target
  }

  /** Direct manipulation detaches before ordinary ownership is decided. */
  private detachTransformedCaptions(base: Scene, members: readonly FabricObject[]) {
    const transformed = new Set(members.map((o) => idOf(o) ?? ''))
    for (const caption of members) {
      const imageId = captionOf(caption)
      if (!imageId) continue
      const rec = toRecord(caption)
      const before = base.objects.find((o) => o.id === rec?.id)
      if (rec?.type !== 'text' || before?.type !== 'text') continue
      if (captionWillDetach(before, rec, transformed)) setCaption(caption, undefined)
    }
  }

  /** Unselected frame members and captions, with where they and the drag target started. */
  private collectFollowers(target: FabricObject): Carry {
    const members = target instanceof ActiveSelection ? target.getObjects() : [target]
    const moved = { direct: new Set<string>(), frames: new Set<string>(), images: new Set<string>() }
    for (const obj of members) {
      const id = idOf(obj)
      if (!id) continue
      moved.direct.add(id)
      if (isFrame(obj)) moved.frames.add(id)
    }
    const objects = this.canvas.getObjects()
    for (const obj of objects) {
      const id = idOf(obj)
      const owner = ownerOf(obj)
      if (id && isMedia(obj) && (moved.direct.has(id) || (owner && moved.frames.has(owner)))) moved.images.add(id)
    }
    const followers: Carry['followers'] = []
    for (const obj of objects) {
      const id = idOf(obj)
      if (id && followsDrag({ id, frameId: ownerOf(obj), captionOf: captionOf(obj) }, moved)) {
        followers.push({ obj, left: obj.left, top: obj.top })
      }
    }
    return { left: target.left, top: target.top, followers }
  }

  private placeObject(obj: FabricObject, left: number, top: number) {
    obj.set({ left, top })
    obj.setCoords()
  }

  private placeFollowers(carry: Carry, target: FabricObject) {
    const dx = target.left - carry.left
    const dy = target.top - carry.top
    for (const f of carry.followers) this.placeObject(f.obj, f.left + dx, f.top + dy)
  }

  /**
   * Ownership follows what the user manipulated. Evaluated from final scene-space centres
   * and frame rectangles, and only when the gesture changed something.
   *  - O1, content in the transformed set: keeps an owner that was transformed with it;
   *    else keeps an owner that still contains it; else joins the front-most frame that
   *    contains it and was NOT transformed in this gesture, or becomes loose.
   *  - O3, a frame in the transformed set whose size changed: members it no longer contains
   *    (and that were not transformed with it) become loose. They are never transferred.
   * A frame never gains a member by being moved, resized or drawn. Followers and
   * everything stationary keep their owner.
   *
   * A layout frame (Slice 8) is judged by its reach as it stood when the gesture began (`standing`,
   * rules Y13, L1), never releases a member a resize leaves outside it (Y27), and a drag let go at
   * `drop` puts what it dragged in at its place there (Y23, Y26). An item that changes frame loses its
   * `span` and `column` (Y44).
   */
  private applyOwnership(base: Scene, members: readonly FabricObject[], standing: ReadonlyMap<string, Standing> = this.arranger.standingAll(), drop?: Point) {
    const now = this.snapshot()
    if (sceneEqual(now, base)) return
    const transformed = new Set(members)
    const coTransformed = new Set<string>()
    for (const m of members) if (isFrame(m)) coTransformed.add(idOf(m) ?? '')

    const frames = this.framesByReach(now.frames, standing, coTransformed)
    const owners = new Map(base.objects.map((rec) => [rec.id, rec.frameId]))
    for (const m of members) {
      if (isFrame(m) || captionOf(m)) continue
      setOwner(m, ownerAfterManipulation(ownerOf(m), centerOf(m), frames, coTransformed))
      if (ownerOf(m) !== owners.get(idOf(m) ?? '')) setItemLayout(m, { span: undefined, column: undefined })
    }
    for (const id of coTransformed) {
      if (standing.has(id)) continue // Y27: a layout frame keeps every member, whatever a resize leaves outside it
      const before = base.frames.find((f) => f.id === id)
      const after = now.frames.find((f) => f.id === id)
      if (!before || !after || (before.width === after.width && before.height === after.height)) continue
      const rest = this.canvas.getObjects().filter((o) => ownerOf(o) === id && !transformed.has(o) && !captionOf(o))
      const released = new Set(membersToRelease(after, rest.map((o) => ({ id: idOf(o) ?? '', centre: centerOf(o) }))))
      for (const o of rest) if (released.has(idOf(o) ?? '')) setOwner(o, undefined)
    }
    if (drop) this.dropIntoLayouts(base, members, standing, drop, coTransformed)
  }

  /**
   * A proportional scale is limited by one common factor for everything it transforms,
   * computed from pre-gesture values, and only then folded into the members. Folding
   * and baking apply no further limit, so proportions are exact. A frame resized on its
   * own is not proportional and is limited per axis instead.
   */
  private settleScale(base: Scene, transform: Transform, members: readonly FabricObject[]) {
    if (!isScaleAction(transform)) return
    const target = transform.target
    if (!(target instanceof ActiveSelection) && isFrame(target)) {
      this.bakeFrameAlone(base, transform)
      return
    }
    const baseTexts: Array<{ fontSize: number }> = []
    const baseFrames: FrameRecord[] = []
    for (const m of members) {
      const id = idOf(m)
      if (isFrame(m)) {
        const rec = base.frames.find((f) => f.id === id)
        if (rec) baseFrames.push(rec)
      } else if (this.text.isText(m)) {
        const rec = base.objects.find((o) => o.id === id)
        if (rec?.type === 'text') baseTexts.push({ fontSize: rec.fontSize })
      }
    }
    this.limitScale(transform, baseFrames, baseTexts)

    if (target instanceof ActiveSelection) {
      // Judged per member, on its absolute scale: a selection that returns to scale 1 can
      // still leave a member scaled (one that joined while the selection was scaled).
      if (members.some((o) => (this.text.isText(o) || isFrame(o)) && hasResidualScale(o))) {
        // Fold the scale into member text (font size/width) and bake it into member frames
        // (which are stored at scale 1), which means dissolving and re-forming the selection.
        const keep = members.slice()
        this.canvas.discardActiveObject()
        for (const o of keep) {
          if (this.text.isText(o)) this.text.normalizeScale(o)
          else if (isFrame(o)) bakeFrame(o)
        }
        this.selectByIds(keep)
      }
    } else if (this.text.isText(target)) {
      this.text.normalizeScale(target)
    }
  }

  /**
   * A frame resized on its own: its scale becomes its size. Each side may not go below
   * the minimum, or below its own pre-gesture length if that was already smaller (it may
   * grow, and is never snapped up). The edge opposite the dragged handle stays fixed.
   */
  private bakeFrameAlone(base: Scene, transform: Transform) {
    const frame = transform.target
    const before = base.frames.find((f) => f.id === idOf(frame))
    const anchor = frame.translateToOriginPoint(frame.getCenterPoint(), transform.originX, transform.originY)
    let width = frame.width * Math.abs(frame.scaleX)
    let height = frame.height * Math.abs(frame.scaleY)
    if (before) {
      width = Math.max(width, minFrameSide(before.width))
      height = Math.max(height, minFrameSide(before.height))
    }
    frame.set({ width: roundPositive(width), height: roundPositive(height), scaleX: 1, scaleY: 1 })
    frame.setPositionByOrigin(anchor, transform.originX, transform.originY)
    frame.setCoords()
  }

  /**
   * Replaces the requested scale factor of a finished scale gesture by the allowed one,
   * keeping the gesture's own anchor (the corner opposite the dragged handle) fixed.
   */
  private limitScale(transform: Transform, baseFrames: readonly FrameRecord[], baseTexts: ReadonlyArray<{ fontSize: number }>) {
    const target = transform.target
    const original = transform.original
    if (!original.scaleX || !original.scaleY) return
    const requested = target.scaleX / original.scaleX
    const allowed = allowedScaleFactor(requested, baseFrames, baseTexts)
    if (Math.abs(allowed - requested) <= 1e-9) return
    const anchor = target.translateToOriginPoint(target.getCenterPoint(), transform.originX, transform.originY)
    target.set({ scaleX: original.scaleX * allowed, scaleY: original.scaleY * allowed })
    target.setPositionByOrigin(anchor, transform.originX, transform.originY)
    target.setCoords()
  }

  /**
   * Abandons the gesture in progress (Esc, window blur, going read-only) and restores
   * the board from before it. No history entry and no save. Returns false when there
   * was nothing to cancel.
   */
  private cancelGesture(): boolean {
    this.clearFeedback()
    const g = this.gesture
    if (!g) return false
    if (g.draft) {
      // Nothing on the board has changed yet: just drop the rectangle being drawn.
      this.gesture = null
      this.canvas.draft = null
      this.canvas.requestRenderAll()
      return true
    }
    if (g.wire) {
      g.wire.end()
      this.gesture = null
      this.canvas.requestRenderAll()
      return true
    }
    this.applying = true // Fabric may fire `object:modified` while its transform is ended; it must not settle
    try {
      if (g.transform && this.canvas._currentTransform === g.transform) this.canvas.endCurrentTransform()
    } finally {
      this.applying = false
    }
    this.applyRecords(g.base)
    this.gesture = null // also invalidates a queued settlement
    // Rule Y48, point 5: then layout frames are arranged, as after Undo (a note that grew meanwhile pushes the cards under it).
    if (this.rearrangeLaidOut()) this.autosaver.markDirty()
    this.syncState()
    return true
  }

  private queueIdle() {
    queueMicrotask(() => this.idle())
  }

  private isPasteEditBlocked(): boolean {
    return this.crop !== null || this.state.editingText || this.text.editedTarget() !== null
  }

  /** True when keyboard focus is inside an editable UI field or a panel that owns its own clipboard. */
  private hasEditableFocus(): boolean {
    const active = this.host.ownerDocument.activeElement
    return isEditableTarget(active) || (active instanceof Element && active.closest('[data-clipboard="own"]') !== null)
  }

  /** The board is at rest: apply what had to wait for a gesture, edit or crop to end. */
  private idle() {
    if (this.gesture || !this.editable) return
    const blocked = this.isPasteEditBlocked()
    const ready: StagedImport[] = []
    const waiting: StagedImport[] = []
    for (const batch of this.stagedImports) {
      if (batch.fromPaste && blocked) waiting.push(batch)
      else ready.push(batch)
    }
    this.stagedImports = waiting
    for (const batch of ready) {
      this.applyImport(batch.records, {
        ...(batch.fromPaste && { fromPaste: true, preserveSelection: batch.selectionEpoch !== this.selectionEpoch || this.hasEditableFocus() }),
        ...(batch.point && { point: batch.point }),
      })
    }
    // In the order they were requested, so the latest request for an image is the one left showing.
    for (const job of this.stagedReplacements.splice(0).sort((a, b) => a.seq - b.seq)) this.applyReplace(job)
  }

  private dropStagedImports() {
    const noun = this.stagedImports.some((batch) => batch.records.some((r) => r.type === 'video')) ? 'file' : 'image'
    const dropped = this.stagedImports.reduce((n, batch) => n + batch.records.length, 0)
    this.stagedImports = []
    const replacements = this.stagedReplacements.length
    this.stagedReplacements = []
    // One notice slot: both facts go in one message.
    const why = 'because the board became read-only.'
    if (dropped > 0 && replacements > 0) {
      const images = (n: number, kind = 'image') => `${n} ${kind}${n === 1 ? '' : 's'}`
      this.notify('error', `${images(dropped, noun)} ${dropped === 1 ? 'was' : 'were'} not added and ${images(replacements)} ${replacements === 1 ? 'was' : 'were'} not replaced ${why}`)
    } else if (dropped > 0) {
      this.notify('error', `${dropped} ${noun}${dropped === 1 ? ' was' : 's were'} not added ${why}`)
    } else if (replacements > 0) {
      this.notify('error', `${replacements === 1 ? 'An image was' : `${replacements} images were`} not replaced ${why}`)
    }
  }

  /** The canvas is as large as the element that holds it. */
  private followSize() {
    const ro = new ResizeObserver(() => {
      const { width, height } = this.host.getBoundingClientRect()
      const size = { width: Math.floor(width), height: Math.floor(height) }
      if (size.width <= 0 || size.height <= 0) return
      if (size.width === this.canvas.getWidth() && size.height === this.canvas.getHeight()) return
      this.canvas.setDimensions(size)
      this.jumpReturn = null
      this.setState({ canvasSize: size, jumpReturns: false })
      this.canvas.requestRenderAll()
    })
    ro.observe(this.host)
    this.cleanups.push(() => ro.disconnect())
  }

  /** Viewer mode: Fabric's own listeners go and the editor adds none, so no mouse, touch, key, drop or paste reaches the board. */
  private bindViewer() {
    this.canvas.removeListeners()
    this.canvas.wrapperEl.style.pointerEvents = 'none'
    this.canvas.labelsFrom = VIEWER_LABELS_FROM
    this.followSize()
  }

  private bindDomEvents() {
    const wrapper = this.canvas.wrapperEl
    const listen = <K extends keyof HTMLElementEventMap>(
      el: HTMLElement,
      type: K,
      fn: (e: HTMLElementEventMap[K]) => void,
      opts?: AddEventListenerOptions,
    ) => {
      el.addEventListener(type, fn, opts)
      this.cleanups.push(() => el.removeEventListener(type, fn, opts))
    }

    // The stage holding the scene layer and the canvas: while a text is edited the canvas takes no
    // presses (the card and the items in front of it do), and they must still be routed here.
    const stage = this.host

    // Runs before Fabric (capture phase): decides which presses Fabric may see at all.
    listen(
      stage,
      'mousedown',
      (e) => {
        if (!this.live) {
          // Still hydrating: the board is inert.
          e.preventDefault()
          e.stopPropagation()
          return
        }
        // The second press of a double-click begun by a click that followed a link does nothing (rule K4).
        this.dblClickAfterLink = this.pressFollowedLink && e.detail >= 2
        this.pressFollowedLink = false
        this.editLinkPress = null
        if (this.dblClickAfterLink) {
          e.preventDefault()
          e.stopPropagation()
          return
        }
        if (this.text.editedTarget()) {
          this.editingPress(e)
          return
        }
        if (e.button !== 0) {
          // Fabric must never observe a non-primary button: its handlers would drop the
          // document listeners of a primary drag that is still in progress.
          e.preventDefault()
          e.stopPropagation()
          if (e.button === 1 && !this.primaryDown && !this.crop?.drag) {
            this.finishEditing({ keepCrop: true }) // panning keeps crop mode open
            this.beginPan(e)
          }
          return
        }
        if (this.state.handActive) {
          e.preventDefault()
          e.stopPropagation()
          this.finishEditing({ keepCrop: true })
          this.beginPan(e)
          return
        }
        if (this.crop) {
          // Crop mode: Fabric never sees a primary press, so no Fabric gesture can begin.
          e.preventDefault()
          e.stopPropagation()
          this.cropPress(e)
          return
        }
        if (this.editable && !this.busy && this.wirePress(e)) {
          e.preventDefault()
          e.stopPropagation()
          return
        }
        this.dblClickAfterCrop = this.pressAppliedCrop
        this.pressAppliedCrop = false
        this.primaryDown = true
      },
      { capture: true },
    )

    // The double-click begun by a click that followed a link starts no edit, crop or rename (rule K4).
    listen(
      stage,
      'dblclick',
      (e) => {
        if (!this.dblClickAfterLink) return
        e.preventDefault()
        e.stopPropagation()
      },
      { capture: true },
    )

    // Crop mode: the cursor says what a press would grab (Fabric applies `defaultCursor`, as nothing is a target).
    // Wire hover: highlights edge ports and wires without touching the document.
    listen(
      wrapper,
      'mousemove',
      (e) => {
        const s = this.crop
        if (s && !s.drag && !this.state.handActive) {
          const hit = this.cropHitAt(s, e)
          this.canvas.defaultCursor = hit ? cropCursor(hit, s.full.angle) : 'default'
          return
        }
        this.updateWireHover(e)
      },
      { capture: true },
    )

    // One permanent release listener. Capture on window runs before Fabric's own
    // (bubble-phase, document) listener, so it can keep non-primary releases from it.
    const onMouseUp = (e: MouseEvent) => {
      // A Ctrl/Cmd+click on linked words in the edited text: leave the edit and jump (rule K3).
      const linkPress = this.editLinkPress
      this.editLinkPress = null
      // Still Ctrl or Cmd alone at the release, as at the press.
      if (linkPress && e.button === 0 && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && this.text.linkInEdit(e.target) === linkPress.frame) {
        queueMicrotask(() => {
          if (this.followLink(linkPress.frame)) this.pressFollowedLink = true
        })
      }
      if (e.button === 0) {
        this.primaryDown = false
        if (this.pan?.button === 0) this.pan.end()
        return // Fabric finishes its drag with this event
      }
      if (this.pan?.button === e.button) this.pan.end()
      this.healPrimaryDown(e.buttons)
      // A primary drag is in progress: this release is not Fabric's business, and letting
      // it through would end Fabric's tracking of the drag.
      if (this.primaryDown) e.stopPropagation()
    }
    // Chromium sends no `mouseup` for a release over a disabled control (a greyed-out panel button),
    // only a `pointerup`: a drag released there would never end for Fabric or for the editor, and the
    // next move would undo it. Such a release is passed on as the `mouseup` it should have been, from
    // the control's enabled parent, so it reaches the window and the document like any other; nothing
    // is clicked (no `mousedown` went with it) and the control does not act.
    const onPointerUp = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || !(e.target instanceof Element)) return
      const disabled = e.target.closest(':disabled')
      if (!disabled) return
      const from = disabled.parentElement ?? disabled.ownerDocument.body
      from.dispatchEvent(
        new MouseEvent('mouseup', {
          bubbles: true,
          cancelable: true,
          composed: true,
          view: window,
          clientX: e.clientX,
          clientY: e.clientY,
          screenX: e.screenX,
          screenY: e.screenY,
          button: e.button,
          buttons: e.buttons,
          ctrlKey: e.ctrlKey,
          shiftKey: e.shiftKey,
          altKey: e.altKey,
          metaKey: e.metaKey,
        }),
      )
    }
    // A press on a disabled control gets no `mousedown` either, so nothing can keep its default from
    // taking the keyboard away from the text being edited: its `pointerdown` default is prevented
    // instead (a disabled control does nothing with a press anyway; its hover tip still shows).
    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && e.target instanceof Element && e.target.closest(':disabled')) e.preventDefault()
    }
    // A native drag (e.g. dragging selected text) ends with `dragend` and no `mouseup` at all.
    const onDragEnd = () => this.healPrimaryDown(0)
    const onMouseDown = (e: MouseEvent) => this.healPrimaryDown(e.button === 0 ? 0 : e.buttons)
    const onMouseMove = (e: MouseEvent) => {
      // A Ctrl/Cmd+press on a link in the edited text that moves is a drag: it follows nothing, even if it comes back.
      const linkPress = this.editLinkPress
      if (linkPress && (Math.abs(e.clientX - linkPress.x) > LINK_CLICK_SLOP || Math.abs(e.clientY - linkPress.y) > LINK_CLICK_SLOP)) this.editLinkPress = null
      this.healPrimaryDown(e.buttons)
    }
    window.addEventListener('mousedown', onMouseDown, { capture: true })
    window.addEventListener('mouseup', onMouseUp, { capture: true })
    window.addEventListener('mousemove', onMouseMove, { capture: true })
    window.addEventListener('dragend', onDragEnd, { capture: true })
    window.addEventListener('pointerup', onPointerUp, { capture: true })
    window.addEventListener('pointerdown', onPointerDown, { capture: true })
    this.cleanups.push(() => {
      window.removeEventListener('pointerup', onPointerUp, { capture: true })
      window.removeEventListener('pointerdown', onPointerDown, { capture: true })
      window.removeEventListener('mousedown', onMouseDown, { capture: true })
      window.removeEventListener('mouseup', onMouseUp, { capture: true })
      window.removeEventListener('dragend', onDragEnd, { capture: true })
      window.removeEventListener('mousemove', onMouseMove, { capture: true })
    })

    listen(
      stage,
      'wheel',
      (e) => {
        e.preventDefault()
        if (!this.live) return
        const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.host.clientHeight : 1
        // A wheel gesture belongs to whatever it started on (plan Section 4): a fixed-height text
        // scrolls by as much as the board would have moved, and stops at its end; the board pans.
        const owner = this.wheel.route(e.timeStamp, e.ctrlKey || e.metaKey, () => this.wheelOwner(e))
        if (owner === 'zoom') {
          const rect = this.host.getBoundingClientRect()
          const at = { x: e.clientX - rect.left, y: e.clientY - rect.top }
          this.setViewport(zoomAround(this.getViewport(), at, this.getViewport().zoom * Math.exp((-e.deltaY * unit) / 300)))
        } else if (owner.kind === 'card') {
          this.scene.layer.scrollCardBy(owner.id, (e.deltaY * unit) / this.getViewport().zoom)
        } else {
          const vp = this.getViewport()
          const dx = (e.shiftKey && e.deltaX === 0 ? e.deltaY : e.deltaX) * unit
          const dy = (e.shiftKey && e.deltaX === 0 ? 0 : e.deltaY) * unit
          this.setViewport({ ...vp, panX: vp.panX - dx, panY: vp.panY - dy })
        }
      },
      { passive: false },
    )

    // While a text is edited, the browser's own menu opens in the card only (the canvas stops its own).
    listen(this.host, 'contextmenu', (e) => {
      if (this.text.editedTarget() && !this.text.pressInsideEdit(e)) e.preventDefault()
    })
    // The board does not follow a caret typed out of view, as on the canvas (plan Section 7, rule 5):
    // the browser and ProseMirror scroll every ancestor of the edited card that can scroll at all to
    // show the caret, and `.workspace` hides a few pixels of overflow. Put any such ancestor back
    // before it is painted (scroll events come before the frame is drawn).
    const keepStill = (e: Event) => {
      const el = e.target
      if (!(el instanceof HTMLElement) || !el.contains(this.host) || (el.scrollTop === 0 && el.scrollLeft === 0)) return
      el.scrollTop = 0
      el.scrollLeft = 0
    }
    document.addEventListener('scroll', keepStill, { capture: true })
    this.cleanups.push(() => document.removeEventListener('scroll', keepStill, { capture: true }))

    this.followSize()

    const onKeyDown = (e: KeyboardEvent) => {
      this.updateSnapModifier(e)
      this.handleKeyDown(e)
    }
    const onKeyUp = (e: KeyboardEvent) => {
      this.updateSnapModifier(e)
      this.text.onKeyUp() // what the key typed has arrived by now, if it typed anything
      if (e.code === 'Space' && this.spaceHeld) {
        this.spaceHeld = false
        this.applyToolState()
      }
    }
    const onBlur = () => {
      this.clearVideoHover()
      this.editLinkPress = null
      if (this.spaceHeld) {
        this.spaceHeld = false
        this.applyToolState()
      }
      // The release of whatever was held may never arrive: undo the unfinished gesture.
      this.pan?.end()
      if (this.primaryDown) this.healPrimaryDown(0)
      else if (this.cancelGesture()) this.queueIdle()
      // A crop handle drag returns to where it began; crop mode stays open.
      if (this.crop?.drag) this.endCropDrag(false)
    }
    const onHide = () => {
      if (document.visibilityState !== 'hidden') return
      this.clearVideoHover()
      this.videoPool.pauseAll()
      settleFocusedField() // rule L1: a title or name being typed is taken first, so the save below carries it
      this.feedback.edgePan.pause()
      this.autosaver.hide() // rule 36: a vault's closing save leaves from here, at once
      void this.notes?.flush()
    }
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      settleFocusedField() // rule L2: before deciding whether anything is unsaved
      if (this.autosaver.hasUnsavedChanges || this.losingNotes()) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    // Copy, cut and paste of board objects (rules C1 to C12): the browser's own events, so the keys and
    // the Edit menu both work and no permission is asked. Bubble phase on the document: a panel that
    // stops a paste on its way up keeps it.
    const onCopy = (e: ClipboardEvent) => this.copyToClipboard(e, false)
    const onCut = (e: ClipboardEvent) => this.copyToClipboard(e, true)
    const onPaste = (e: ClipboardEvent) => this.pasteFromClipboard(e)
    // Where a paste lands: the last mouse position, while it was over the board (not over a panel,
    // the header or the toolbar). The only state a paste remembers.
    const onPointer = (e: MouseEvent) => {
      this.pointer = e.target instanceof Node && this.host.contains(e.target) ? { x: e.clientX, y: e.clientY } : null
    }
    // Out of the window: nothing is under the pointer any more.
    const onPointerLeave = (e: MouseEvent) => {
      if (e.relatedTarget === null) this.pointer = null
    }
    // A held key's repeat (an auto-repeating Ctrl/Cmd+V pastes once per press).
    const onKeyRepeat = (e: KeyboardEvent) => {
      this.keyRepeating = e.repeat
    }
    const onKeyRelease = () => {
      this.keyRepeating = false
    }
    const onFieldFocus = (e: FocusEvent) => {
      if (e.target instanceof HTMLInputElement && e.target.hasAttribute(SETTLE_ON_LEAVE)) {
        this.setState({})
        if (e.type === 'focusout') {
          queueMicrotask(() => {
            if (this.disposed) return
            this.setState({})
            this.flushDeferredExternal()
          })
        }
      }
    }
    document.addEventListener('focusin', onFieldFocus)
    document.addEventListener('focusout', onFieldFocus)
    document.addEventListener('copy', onCopy)
    document.addEventListener('cut', onCut)
    document.addEventListener('paste', onPaste)
    window.addEventListener('mousemove', onPointer, { capture: true })
    window.addEventListener('mousedown', onPointer, { capture: true })
    document.addEventListener('mouseout', onPointerLeave, { capture: true })
    window.addEventListener('keydown', onKeyRepeat, { capture: true })
    window.addEventListener('keyup', onKeyRelease, { capture: true })
    this.cleanups.push(() => {
      document.removeEventListener('focusin', onFieldFocus)
      document.removeEventListener('focusout', onFieldFocus)
      document.removeEventListener('copy', onCopy)
      document.removeEventListener('cut', onCut)
      document.removeEventListener('paste', onPaste)
      window.removeEventListener('mousemove', onPointer, { capture: true })
      window.removeEventListener('mousedown', onPointer, { capture: true })
      document.removeEventListener('mouseout', onPointerLeave, { capture: true })
      window.removeEventListener('keydown', onKeyRepeat, { capture: true })
      window.removeEventListener('keyup', onKeyRelease, { capture: true })
      this.pointer = null
    })

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    window.addEventListener('pagehide', onHide)
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('beforeunload', onBeforeUnload)
    this.cleanups.push(() => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('pagehide', onHide)
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('beforeunload', onBeforeUnload)
    })
  }

  /**
   * A press while a text is edited (plan Section 4, the editing row of the
   * routing table). Inside the edited text, where nothing covers it (judged as the canvas judges a
   * press, `pressInsideEdit`), it is the browser's and the view's:
   * the caret or a selection, a word on a double-click, the browser's own menu on the right button.
   * The middle button ends the edit and pans. Any other primary press (empty canvas, a frame's
   * interior, label or outline, another object, an unlocked object in front of the card) ends the
   * edit and is then given to the canvas as the same press, so that one press both ends the edit and
   * selects, drags, Shift-selects, marquees or starts a Text-tool box (the Outside path).
   */
  private editingPress(e: MouseEvent) {
    const inside = this.text.pressInsideEdit(e)
    if (e.button !== 0) {
      if (e.button === 2 && inside) return
      e.preventDefault()
      e.stopPropagation()
      if (e.button === 1 && !this.primaryDown) {
        this.finishEditing({ keepCrop: true })
        this.beginPan(e)
      }
      return
    }
    if (inside) {
      // Ctrl/Cmd+press on linked words: its release, if the pointer never moved, follows the link (rule K3).
      // The press itself stays the browser's, like any press in the text: it places the caret and a drag
      // from it selects, so a selection made earlier is never left standing for the next key to replace.
      const frame = (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey ? this.text.linkInEdit(e.target) : null
      const edited = this.text.editedTarget()
      // Not through something locked lying over the words (`uncoveredAt`).
      if (frame && edited && this.uncoveredAt(edited, e)) this.editLinkPress = { frame, x: e.clientX, y: e.clientY }
      // In the edited text: the browser places the caret, unless it would not route this press there.
      if (this.text.strayPressInEdit(e)) {
        e.preventDefault()
        e.stopPropagation()
      }
      return
    }
    e.preventDefault()
    e.stopPropagation()
    const left = this.text.editedTarget()
    // Rule Y47.8: ending the first edit of a new text started in a layout frame can join it there, which moves
    // cards. What was under the pointer is found before anything moves, and the press goes to that.
    const point = this.canvas.getScenePoint(e)
    const joins = left !== null && this.joining?.obj === left
    const pressed = joins ? this.pressTargetAt(point) : undefined
    this.finishEditing()
    if (this.text.editedTarget()) return // the edit could not end: nothing else happens
    // Fabric hides an edited text's handles for the whole edit, the press that ends it included:
    // that press never grabs a handle of the text it leaves (they come back once Fabric has taken it).
    const controls = left?.hasControls === true
    if (left && controls) left.hasControls = false
    // Rule Y47.8: what was pressed has moved from under the pointer: it is selected, and nothing is dragged.
    if (joins && pressed && this.canvas.searchPossibleTargets([pressed], point).target !== pressed) {
      if (left && controls) left.hasControls = true
      this.canvas.discardActiveObject()
      if (pressed.selectable && this.editable) this.selectByIds([pressed])
      this.canvas.requestRenderAll()
      this.syncSelection()
      return
    }
    // Rule Y47.8: whatever joining put in front of what was pressed (or under a press on nothing) takes no
    // part in this press, so the canvas is given it as it would have been before the join.
    const passed: FabricObject[] = []
    if (joins) {
      for (let found = this.pressTargetAt(point); found && found !== pressed && passed.length < 64; found = this.pressTargetAt(point)) {
        passed.push(found)
        found.evented = false
      }
    }
    const { clientX, clientY, screenX, screenY, button, buttons, shiftKey, ctrlKey, altKey, metaKey, detail } = e
    try {
      this.canvas.upperCanvasEl.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, cancelable: true, composed: true, view: window, clientX, clientY, screenX, screenY, button, buttons, shiftKey, ctrlKey, altKey, metaKey, detail }),
      )
    } finally {
      if (left && controls) left.hasControls = true
      for (const o of passed) o.evented = true
    }
  }

  /** What a press at a scene point lands on among the board's objects (a frame by its label or outline), the selection given no priority. */
  private pressTargetAt(point: FabricPoint): FabricObject | undefined {
    return this.canvas.searchPossibleTargets(this.canvas.getObjects(), point).target
  }

  /**
   * The primary release can be lost (it went to another window, or a native drag ended
   * without one). The first mouse event that proves the release was lost cancels the old
   * gesture before Fabric can move it again. A new primary press also proves it was lost.
   */
  private healPrimaryDown(buttons: number) {
    if (!this.primaryDown || (buttons & 1) !== 0) return
    this.primaryDown = false
    // A range drag inside the text being edited stays as it is (the edit and its range go on): it is the browser's.
    if (this.cancelGesture()) this.queueIdle()
  }

  /**
   * Starts a pan owned by the button that started it. That button's release ends it (or a
   * blur, or a move that shows the button is no longer held, in case the release was lost).
   */
  private beginPan(start: MouseEvent) {
    this.pan?.end()
    let last = { x: start.clientX, y: start.clientY }
    const held = buttonMask(start.button)
    this.canvas.upperCanvasEl.style.cursor = 'grabbing'
    const move = (e: MouseEvent) => {
      if ((e.buttons & held) === 0) {
        end()
        return
      }
      const vp = this.getViewport()
      this.setViewport({ ...vp, panX: vp.panX + (e.clientX - last.x), panY: vp.panY + (e.clientY - last.y) })
      last = { x: e.clientX, y: e.clientY }
    }
    const end = () => {
      window.removeEventListener('mousemove', move)
      this.canvas.upperCanvasEl.style.cursor = ''
      this.pan = null
      if (this.state.selection?.video) this.setState({})
    }
    window.addEventListener('mousemove', move)
    this.pan = { button: start.button, end }
    if (this.state.videoOverlay || this.hoveredVideo) this.setState({})
  }

  handleKeyDown(e: KeyboardEvent) {
    if (!this.live) return
    const active = this.canvas.getActiveObject()
    const ctx = {
      editingText: this.state.editingText,
      textSelected: this.text.isText(active) && !this.text.isEditing(active),
      hasSelection: !!active,
      canEditCaption: e.key === 'Enter' && !e.defaultPrevented && this.captionImage() !== undefined,
    }
    if (this.busy) {
      // Mid-gesture: Esc cancels it, zoom still works, everything else waits.
      const action = resolveShortcut(e, ctx)
      if (action === 'escape') {
        e.preventDefault()
        const drawing = this.gesture?.draft !== undefined
        this.cancelGesture()
        if (drawing) this.switchTool('select') // Esc while drawing a frame also leaves the Frame tool
        this.queueIdle()
      } else if (action && ZOOM_ACTIONS.has(action)) {
        e.preventDefault()
        this.run(action)
      } else if (action) {
        e.preventDefault() // a shortcut that is ignored: the browser must not act on it either (Ctrl+A would select the page's text)
      }
      return
    }
    // A key the text being edited claims (see the adapter's `onKeyDown`).
    if (this.text.onKeyDown(e)) return
    if (isPanHoldKey(e, ctx)) {
      e.preventDefault()
      if (!this.spaceHeld) {
        this.spaceHeld = true
        this.applyToolState()
      }
      return
    }
    const action = resolveShortcut(e, ctx)
    if (this.crop) {
      // Crop mode: Esc cancels, Enter applies, zoom works (and Space pans, above); nothing else.
      if (action === 'escape') {
        e.preventDefault()
        this.cancelCrop()
      } else if (isConfirmKey(e, ctx)) {
        e.preventDefault()
        this.applyCrop()
      } else if (action && ZOOM_ACTIONS.has(action)) {
        e.preventDefault()
        this.run(action)
      } else if (action) {
        e.preventDefault() // a shortcut that is ignored: the browser must not act on it either
      }
      return
    }
    if (!action) return
    e.preventDefault()
    this.run(action)
  }

  /** Single dispatch point for shortcuts; UI buttons call the methods directly. */
  run(action: ShortcutAction) {
    switch (action) {
      case 'undo':
        return this.undo()
      case 'redo':
        return this.redo()
      case 'delete':
        return this.deleteSelection()
      case 'select-all':
        return this.selectAll()
      case 'duplicate':
        return this.duplicateSelection()
      case 'edit-caption':
        return this.editCaption()
      case 'frame-navigator':
        if (this.canNavigateFrames()) this.openFrameNavigator?.()
        return
      case 'tool-select':
        return this.setTool('select')
      case 'tool-hand':
        return this.setTool('hand')
      case 'tool-text':
        return this.setTool('text')
      case 'tool-frame':
        return this.setTool('frame')
      case 'tool-wire':
        return this.setTool('wire')
      case 'add-image':
        return this.editable && !this.busy ? this.imagePicker?.() : undefined
      case 'zoom-in':
        return this.zoomBy(ZOOM_STEP)
      case 'zoom-out':
        return this.zoomBy(1 / ZOOM_STEP)
      case 'zoom-fit':
        return this.fit()
      case 'zoom-reset':
        return this.resetZoom()
      case 'layer-forward':
        return this.arrange('forward')
      case 'layer-backward':
        return this.arrange('backward')
      case 'layer-front':
        return this.arrange('front')
      case 'layer-back':
        return this.arrange('back')
      case 'toggle-lock':
        return this.toggleSelectionLock()
      case 'format-bold':
        return this.toggleMark('bold')
      case 'format-italic':
        return this.toggleMark('italic')
      case 'format-underline':
        return this.toggleMark('underline')
      case 'link-picker':
        return this.openLinkPicker()
      case 'ignore':
        return
      case 'escape':
        if (this.busy) return
        if (this.state.tool !== 'select') this.setTool('select')
        else if (this.selectedWireId !== null) {
          this.selectedWireId = null
          this.canvas.requestRenderAll()
          this.syncState()
        } else {
          this.canvas.discardActiveObject()
          this.canvas.requestRenderAll()
        }
    }
  }

  private imagePicker: (() => void) | null = null

  /** The UI registers the file picker it owns so the `i` shortcut can open it. */
  setImagePicker(open: (() => void) | null) {
    this.imagePicker = open
  }

  private frameRenamer: (() => void) | null = null

  private openFrameNavigator: (() => void) | null = null

  setFrameNavigator(open: (() => void) | null) {
    this.openFrameNavigator = open
  }

  setLayerPressActive(active: boolean) {
    this.layerPressActive = active
  }

  /** The UI registers how to put the cursor in the selected frame's name field (double-click on a label). */
  setFrameRenamer(focus: (() => void) | null) {
    this.frameRenamer = focus
  }

  // ---- tools ----------------------------------------------------------------------

  setTool(tool: Tool) {
    if (!this.live || this.busy) return
    this.switchTool(tool)
  }

  /** Unguarded tool change, for the editor's own use (it never runs while a gesture is unsettled). */
  private switchTool(tool: Tool) {
    if (tool !== 'hand' && !this.editable) tool = 'hand' // read-only boards can only be panned and zoomed
    this.finishEditing()
    this.setState({ tool })
    this.applyToolState()
  }

  private applyToolState() {
    const { tool } = this.state
    const hand = tool === 'hand' || this.spaceHeld
    const editable = this.state.ready && !boardLocked(this.state)
    const cropping = this.crop !== null
    this.canvas.selection = editable && tool === 'select' && !hand && !cropping
    // The Frame and Wire tools act over whatever is there: Fabric must not grab or select objects.
    // Nor does anything while cropping (the editor handles those presses itself).
    this.canvas.skipTargetFind = hand || !editable || tool === 'frame' || tool === 'wire' || cropping
    this.canvas.defaultCursor = hand ? 'grab' : tool === 'text' ? 'text' : tool === 'frame' || tool === 'wire' ? 'crosshair' : 'default'
    this.canvas.hoverCursor = hand ? 'grab' : tool === 'text' ? 'text' : tool === 'frame' || tool === 'wire' ? 'crosshair' : 'move'
    this.canvas.requestRenderAll()
    this.setState({ handActive: hand })
  }

  /**
   * Leaves the current edit before a command runs: an open crop is applied (its own history
   * step if it changed anything) and a text being edited is left (typed text is committed as
   * its own step). Every command calls this first, so none can run against a temporarily
   * un-cropped image. Panning keeps crop mode open (`keepCrop`).
   */
  private finishEditing(opts: { keepCrop?: boolean } = {}) {
    if (!opts.keepCrop) this.applyCrop()
    this.text.finishEditing()
  }

  // ---- image tools: crop, Fit and Fill -------------------------------------------------------

  /**
   * Opens crop mode on the selected image. Only for one unlocked image, on an editable board
   * that is not busy. The whole original is shown in place (the kept pixels do not move) with
   * the crop box over it; Fabric's own handles are hidden and Fabric sees no presses.
   */
  startCrop() {
    if (!this.editable || this.busy || this.crop) return
    const img = this.canvas.getActiveObject()
    if (!isImage(img) || isLocked(img) || img.group) return
    this.finishEditing()
    if (this.state.tool !== 'select') this.switchTool('select')
    if (this.canvas.getActiveObject() !== img) return
    const size = imageSizeOf(img)
    // The proxy is un-cropped, and the scene layer then draws the whole original.
    const start = shownCropOf(img)
    const shown: Placement = { left: img.left, top: img.top, angle: img.angle, scaleX: img.scaleX, scaleY: img.scaleY }
    const full = uncroppedPlacement(shown, start)
    this.crop = {
      base: this.snapshot(),
      target: img,
      before: {
        left: img.left,
        top: img.top,
        cropX: start.x,
        cropY: start.y,
        width: start.width,
        height: start.height,
        hasControls: img.hasControls,
        hasBorders: img.hasBorders,
      },
      size,
      full,
      start,
      rect: { ...start },
      drag: null,
    }
    img.set({ hasControls: false, hasBorders: false })
    setImageCrop(img, undefined)
    img.set({ left: full.left, top: full.top })
    img.setCoords()
    this.applyToolState()
    this.canvas.requestRenderAll()
    this.syncState()
  }

  /** Done, Enter, or a press outside the crop box: applies the crop. Nothing when crop mode is not open. */
  applyCrop() {
    this.closeCrop(true)
  }

  /** Cancel or Esc: restores the image exactly as it was. No history entry and no save. */
  cancelCrop() {
    this.closeCrop(false)
  }

  /**
   * Ends crop mode. A drag in flight ends with the rectangle as it is. Applying a changed crop
   * places the image so that the kept pixels stay where they were shown, decides its owner as
   * after a resize, and records one history step. Applying an unchanged crop, or cancelling,
   * restores the image's own state exactly and records nothing.
   */
  private closeCrop(apply: boolean) {
    const s = this.crop
    if (!s) return
    if (s.drag) this.endCropDrag(true)
    this.crop = null
    const img = s.target
    // The crop as it will be stored (undefined: the whole image), compared with the one it began with.
    const stored = storedCrop(s.rect, s.size)
    const unchanged = sameCrop(stored, storedCrop(s.start, s.size))
    img.set({ hasControls: s.before.hasControls, hasBorders: s.before.hasBorders })
    const onCanvas = this.canvas.getObjects().includes(img)
    if (!apply || unchanged || !onCanvas) {
      const b = s.before
      // Its picture data and size, exactly as they were (no rounding).
      setImageCrop(img, { x: b.cropX, y: b.cropY, width: b.width, height: b.height })
      img.set({ left: b.left, top: b.top })
      img.setCoords()
    } else {
      const at = croppedPlacement(s.full, stored ?? { x: 0, y: 0 })
      setImageCrop(img, stored)
      img.set({ left: at.left, top: at.top })
      img.setCoords()
      // A crop changes the image's box, so it counts as resizing it.
      setOwner(img, this.ownerAfterEdit(img))
    }
    this.applyToolState()
    // The element keeps the last resize or move cursor until Fabric next sets one (on a mouse move): reset it now.
    this.canvas.upperCanvasEl.style.cursor = this.canvas.defaultCursor
    this.canvas.requestRenderAll()
    if (apply && !unchanged && onCanvas) this.commit()
    this.syncState()
  }

  /** What a press at this mouse event would grab in crop mode, or null (outside the crop box). */
  private cropHitAt(s: CropSession, e: MouseEvent): CropHit | null {
    const p = sceneToSource(this.canvas.getScenePoint(e), s.full)
    const zoom = this.getViewport().zoom
    const tolX = CROP_HIT_TOLERANCE / (zoom * Math.abs(s.full.scaleX))
    const tolY = CROP_HIT_TOLERANCE / (zoom * Math.abs(s.full.scaleY))
    return hitCropHandle(p, s.rect, tolX, tolY)
  }

  /** A primary press in crop mode: a handle or the box starts a drag; anywhere else applies the crop. */
  private cropPress(e: MouseEvent) {
    const s = this.crop
    if (!s) return
    if (s.drag) this.endCropDrag(true) // its release was lost
    const hit = this.cropHitAt(s, e)
    if (!hit) {
      this.pressAppliedCrop = true
      this.applyCrop() // like clicking away from a text: the press does nothing else
      return
    }
    const from = sceneToSource(this.canvas.getScenePoint(e), s.full)
    const startRect = { ...s.rect }
    const minW = minCropSide(s.full.scaleX, s.size.width, startRect.width)
    const minH = minCropSide(s.full.scaleY, s.size.height, startRect.height)
    const move = (ev: MouseEvent) => {
      if (this.crop !== s || !s.drag) return
      if ((ev.buttons & 1) === 0) {
        this.endCropDrag(true) // the primary release was lost: the drag ends where it is
        return
      }
      const p = sceneToSource(this.canvas.getScenePoint(ev), s.full)
      s.rect = dragCropRect(startRect, hit, p.x - from.x, p.y - from.y, s.size, minW, minH)
      this.canvas.requestRenderAll()
    }
    const up = (ev: MouseEvent) => {
      if (ev.button === 0 && this.crop === s && s.drag) this.endCropDrag(true) // other buttons never end it
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    s.drag = {
      startRect,
      end: () => {
        window.removeEventListener('mousemove', move)
        window.removeEventListener('mouseup', up)
        s.drag = null
      },
    }
  }

  /** Ends a crop drag, keeping the rectangle or (`keep` false: a window blur) returning it to where the drag began. */
  private endCropDrag(keep: boolean) {
    const s = this.crop
    if (!s?.drag) return
    if (!keep) s.rect = { ...s.drag.startRect }
    s.drag.end()
    this.canvas.requestRenderAll()
    this.syncState() // Undo availability follows the rectangle (see syncState)
  }

  /**
   * Fit: the whole original, at the largest uniform scale at which it fits inside the image's
   * current box, centred on it, same angle. One history step, or nothing when nothing changes.
   * The box changes, so its owner is decided as after a resize.
   */
  fitImage() {
    this.reshapeImage(fitRecord, true)
  }

  /**
   * Fill: the box stays exactly as it is and the image covers it, with the largest centred
   * crop of the original that has the box's aspect ratio. One history step, or nothing.
   * Never changes ownership.
   */
  fillImage() {
    this.reshapeImage(fillRecord, false)
  }

  private reshapeImage(next: (rec: ImageRecord, size: Size) => ImageRecord, decidesOwner: boolean) {
    if (!this.editable || this.busy) return
    this.finishEditing() // an open crop is applied first, as its own step
    const img = this.canvas.getActiveObject()
    if (!isImage(img) || isLocked(img) || img.group) return
    const rec = toRecord(img)
    if (rec?.type !== 'image') return
    const out = next(rec, imageSizeOf(img))
    if (sceneEqual({ frames: [], objects: [rec] }, { frames: [], objects: [out] })) return
    setImageCrop(img, out.crop)
    img.set({ left: out.left, top: out.top, scaleX: out.scaleX, scaleY: out.scaleY })
    img.setCoords()
    if (decidesOwner) setOwner(img, this.ownerAfterEdit(img))
    this.canvas.requestRenderAll()
    this.commit()
  }

  /**
   * Replace image, step 1 (the button): leaves the current edit (an open crop is applied as
   * its own step) and returns the id of the image to replace: the selected image, if it is one
   * unlocked image on an editable board that is not busy; otherwise null. The target is fixed
   * here, not when a file is chosen: the file dialog may stay open while other things happen.
   */
  replaceTarget(): string | null {
    if (!this.editable || this.busy) return null
    this.finishEditing()
    const img = this.canvas.getActiveObject()
    if (!isImage(img) || isLocked(img) || img.group) return null
    return idOf(img) ?? null
  }

  /**
   * Replace image, step 2 (a file was chosen): decodes it, then shows it in the target's box.
   * Applied at once when the board is at rest, otherwise as soon as the gesture in progress has
   * settled; never from a Fabric callback. Nothing changes when the file is not a usable image,
   * the board went read-only, or the target is gone or locked by then.
   */
  async replaceImageFile(targetId: string, file: File): Promise<void> {
    if (this.disposed) return
    if (!this.editable) {
      if (this.live && this.state.readOnly !== null) this.notify('error', `This board is read-only. ${this.state.readOnly}`)
      return
    }
    const name = file.name || 'The file'
    const seq = ++this.replaceSeq // taken before decoding: requests are ordered by when they were made
    let job: ReplaceJob
    try {
      if (!isImageFile(file)) throw new Error('not an image')
      const { asset, el } = await this.decodeImageFile(file)
      job = { targetId, assetId: asset.id, size: { width: el.naturalWidth, height: el.naturalHeight }, seq }
    } catch {
      if (!this.disposed) this.notify('error', `${name} could not be used to replace the image: it is not an image, or it could not be read.`)
      return
    }
    if (this.disposed) return
    if (!this.editable) {
      this.notify('error', 'The image was not replaced because the board became read-only.')
      return
    }
    if (this.busy) this.stagedReplacements.push(job) // applied by idle() once the gesture has settled
    else this.applyReplace(job)
  }

  /**
   * Shows the decoded picture in the target's box, as it is now: same id, owner, stacking,
   * angle and lock, and the same box (centre and displayed size, to stored precision), covered
   * like Fill. Ownership is not re-decided, because the box does not move. One history step.
   */
  private applyReplace(job: ReplaceJob) {
    if (!this.editable || this.busy) return
    // The last pick wins: a picture that arrives after a newer request for the same image has
    // already been applied is dropped silently (its decoded image just stays unreferenced). Undo
    // and redo do not reset this, so an old decode arriving after the newer replacement was
    // undone is still dropped: the simplest rule that never shows a superseded pick.
    if ((this.replaceApplied.get(job.targetId) ?? 0) > job.seq) return
    this.finishEditing() // an open crop is applied first, as its own step
    const img = this.canvas.getObjects().find((o) => idOf(o) === job.targetId)
    const el = this.assets.get(job.assetId)
    if (!isImage(img) || !el) {
      this.notify('error', 'The image could not be replaced: it is no longer on the board.')
      return
    }
    if (isLocked(img)) {
      this.notify('error', 'The image could not be replaced: it is locked. Unlock it and try again.')
      return
    }
    // A member of a multi-selection has coordinates relative to it: take it out while it changes.
    const active = this.canvas.getActiveObject()
    const members = img.group && active instanceof ActiveSelection ? active.getObjects().slice() : null
    if (members) this.canvas.discardActiveObject()
    const rec = toRecord(img)
    if (rec?.type === 'image') {
      const next = replaceRecord(rec, imageSizeOf(img), job.assetId, job.size)
      setImageElement(img, job.assetId, el)
      setImageCrop(img, next.crop)
      img.set({ left: next.left, top: next.top, scaleX: next.scaleX, scaleY: next.scaleY })
      img.setCoords()
      this.replaceApplied.set(job.targetId, job.seq)
    }
    if (members) this.selectByIds(members)
    this.canvas.requestRenderAll()
    this.commit()
  }

  // ---- pins (agent canvas spec rules 71, 72 and R1; src/model/imagePins.ts) ------------------

  /**
   * The image as a pin reads it: its record with its original's size as `sourceWidth` and
   * `sourceHeight`, ready for `pinAnchor` and `regionFromDrag`. Null when it is not an image on
   * the board (or its picture is not decoded). Changes nothing.
   */
  pinImageRecord(imageId: string): ImageRecord | null {
    if (!this.live) return null
    const img = this.canvas.getObjects().find((o) => idOf(o) === imageId)
    const rec = isImage(img) ? toRecord(img) : null
    if (rec?.type !== 'image' || !img) return null
    const size = imageSizeOf(img)
    return { ...rec, sourceWidth: size.width, sourceHeight: size.height }
  }

  /**
   * The image a pin command changes: an unlocked image on an editable board that is not busy, after
   * the current edit has been left (an open crop is applied first, as its own step, as Replace does).
   */
  private pinImage(imageId: string): FabricObject | null {
    if (!this.editable || this.busy) return null
    const find = () => this.canvas.getObjects().find((o) => idOf(o) === imageId)
    const before = find()
    if (!isImage(before) || isLocked(before)) return null
    this.finishEditing()
    const img = find()
    return isImage(img) && !isLocked(img) && this.editable && !this.busy ? img : null
  }

  /** Writes an image's pins as one history step. */
  private writePins(img: FabricObject, pins: readonly ImagePin[]) {
    setImagePins(img, pins)
    this.canvas.requestRenderAll()
    this.commit()
  }

  /**
   * Pins `words` to `region` of an image's original (rules 71, P1 to P3): one undo step. The region is
   * clipped to the original and rounded as stored; the words are trimmed. Refused (false, nothing
   * changes) on a board that is not editable or is busy, for a locked image or one not on the board,
   * for a region with nothing inside the original, and for words that are empty or over 2000
   * characters. The new pin is the image's last.
   */
  addImagePin(imageId: string, region: CropRect, words: string): boolean {
    const text = pinWordsOf(words)
    if (text === null || !isPinRegion(region)) return false
    const img = this.pinImage(imageId)
    if (!img) return false
    const clipped = clipRegion(region, imageSizeOf(img))
    if (!clipped) return false
    const pins = imagePinsOf(img)
    this.writePins(img, [...pins, { id: freshPinId(pins, newId), region: clipped, words: text }])
    return true
  }

  /** Changes a pin's words (one undo step; none when they are the same). Refused as `addImagePin` is, and for a pin the image does not have. */
  editImagePin(imageId: string, pinId: string, words: string): boolean {
    const text = pinWordsOf(words)
    if (text === null) return false
    const img = this.pinImage(imageId)
    if (!img) return false
    const pins = imagePinsOf(img)
    const pin = pins.find((p) => p.id === pinId)
    if (!pin) return false
    if (pin.words === text) return true
    pin.words = text
    this.writePins(img, pins)
    return true
  }

  /** Removes a pin (one undo step). Refused as `addImagePin` is, and for a pin the image does not have. */
  deleteImagePin(imageId: string, pinId: string): boolean {
    const img = this.pinImage(imageId)
    if (!img) return false
    const pins = imagePinsOf(img)
    if (!pins.some((p) => p.id === pinId)) return false
    this.writePins(img, pins.filter((p) => p.id !== pinId))
    return true
  }

  // ---- captions -----------------------------------------------------------------------

  private captionImage(): FabricObject | undefined {
    if (!this.editable || this.busy || this.crop || this.pan) return
    const image = this.canvas.getActiveObject()
    if (!isMedia(image) || isLocked(image)) return
    const caption = this.captionFor(image)
    if (!caption || !isLocked(caption)) return image
  }

  editCaption() {
    const image = this.captionImage()
    if (!image) return
    const imageId = idOf(image)
    const rec = toRecord(image)
    if (!imageId || !rec || !isMediaRecord(rec)) return
    if (this.state.tool !== 'select') this.switchTool('select')
    let caption = this.captionFor(image)
    if (!caption) {
      const fontSize = this.newTextFontSize()
      const placement = captionPlacement(captionImageBounds(rec, imageSizeOf(image)), undefined, { fontSize, width: 0, height: 0 })
      const made = this.build({
        id: newId(), type: 'text', text: '', angle: 0, fontSize, minHeight: 0, ...placement, captionOf: imageId,
        ...(rec.frameId && { frameId: rec.frameId }),
      }, () => undefined)
      if (!this.text.isText(made)) return
      this.canvas.insertAt(this.canvas.getObjects().indexOf(image) + 1, made)
      caption = made
    }
    this.canvas.setActiveObject(caption)
    this.text.startEditing(caption, 'end')
    this.canvas.requestRenderAll()
    this.syncState()
  }

  private captionToDetach(objects: readonly FabricObject[]): FabricObject | undefined {
    if (objects.length !== 1) return
    const selected = objects[0]!
    if (isLocked(selected)) return
    const caption = isMedia(selected) ? this.captionFor(selected) : this.text.isText(selected) ? selected : undefined
    if (!caption || isLocked(caption)) return
    const imageId = captionOf(caption)
    if (!imageId) return
    const image = this.canvas.getObjects().find((o) => idOf(o) === imageId)
    if (isMedia(image) && !isLocked(image)) return caption
  }

  detachCaption() {
    if (!this.editable || this.busy) return
    const caption = this.captionToDetach(this.canvas.getActiveObjects())
    if (!caption) return
    this.finishEditing()
    if (this.text.isBlank(caption)) return // discarded by the ordinary edit exit
    setCaption(caption, undefined)
    this.commit()
  }

  private standaloneText(object: FabricObject | undefined): FabricObject | undefined {
    if (this.text.isText(object) && !captionOf(object)) return object
  }

  /** A box colour is independent of paper and attachment. The image can also style its caption. */
  setCaptionBackground(value?: string) {
    if (!this.editable || this.busy || this.crop || this.pan) return
    const selected = this.canvas.getActiveObjects()
    if (selected.length !== 1) return
    const caption = this.captionToDetach(selected) ?? this.standaloneText(selected[0])
    if (!caption || isLocked(caption)) return
    const color = value === undefined ? '' : captionBackground(value)
    const current = this.text.backgroundOf(caption)
    if (color === undefined || color === current) return
    const coalesce = color && current ? `caption-color:${idOf(caption)}` : undefined
    this.text.setBackground(caption, color)
    this.canvas.requestRenderAll()
    if (this.text.isEditing(caption)) {
      // Like paper, this stays part of the edit. A new empty box isn't in the document yet.
      if (!this.text.isBlank(caption)) this.autosaver.markDirty()
      this.syncState()
      return
    }
    this.commit(coalesce)
  }

  private captionPair(objects: readonly FabricObject[]): { image: FabricObject; text: FabricObject } | undefined {
    if (objects.length !== 2) return
    const image = objects.find(isMedia)
    const text = objects.find((o) => this.text.isText(o))
    if (!image || !text || isLocked(image) || isLocked(text) || captionOf(text) || this.captionFor(image) || this.text.isBlank(text)) return
    return { image, text }
  }

  makeCaption() {
    if (!this.editable || this.busy || !this.captionPair(this.canvas.getActiveObjects())) return
    this.finishEditing()
    const pair = this.captionPair(this.canvas.getActiveObjects())
    if (!pair) return
    const { image, text } = pair
    const imageId = idOf(image)
    const rec = toRecord(text)
    const parent = toRecord(image)
    if (!imageId || rec?.type !== 'text' || !parent || !isMediaRecord(parent)) return
    const width = captionPlacement(captionImageBounds(parent, imageSizeOf(image)), undefined, { ...rec, height: text.height }).width
    // A text made with a click has legacy word wrapping. Rebuild it as a drawn box in its
    // existing stack slot, retaining its id and all its formatting and drawn height.
    const made = this.build({ ...rec, captionOf: imageId, width, minHeight: rec.minHeight ?? 0 }, () => undefined)
    if (!this.text.isText(made)) return
    const index = this.canvas.getObjects().indexOf(text)
    const selected = this.canvas.getActiveObjects().map((o) => o === text ? made : o)
    this.canvas.discardActiveObject()
    this.canvas.remove(text)
    this.canvas.insertAt(index, made)
    this.selectByIds(selected)
    this.canvas.requestRenderAll()
    this.commit()
  }

  // ---- adding content ----------------------------------------------------------------

  private viewCenterScene(): Point {
    return screenToScene(this.getViewport(), { x: this.canvas.getWidth() / 2, y: this.canvas.getHeight() / 2 })
  }

  addText() {
    if (!this.editable || this.busy) return
    this.addTextAt(this.viewCenterScene(), 'center')
  }

  private newTextFontSize(): number {
    return Math.round(clamp(24 / this.getViewport().zoom, 12, 160))
  }

  /**
   * `dragTo`: the Text tool's box was dragged out from `at` to here: it takes the drag's
   * width and minimum height and starts at the drag's smaller x and y, unless the drag is narrower than
   * `MIN_TEXT_DRAG_EMS` font sizes, which is no usable width: then, as without `dragTo`, the
   * default box (ten font sizes wide) at `at`.
   */
  private addTextAt(at: Point, anchor: 'center' | 'top-left', dragTo?: Point) {
    if (!this.editable || this.busy) return
    // Placement is single-use. Switch tools first: switching ends any editing.
    if (this.state.tool !== 'select') this.switchTool('select')
    this.finishEditing()
    const fontSize = this.newTextFontSize()
    const box = dragTo ? rectFromDrag(at, dragTo) : undefined
    const drag = box && box.width >= fontSize * MIN_TEXT_DRAG_EMS ? box : undefined
    // On paper, a drawn rectangle is the sheet; a click puts the words, not the sheet, at the press
    // point, and the words still wrap at ten font sizes (the sheet is the padding wider).
    const surface = newTextSurface()
    const pad = paperPad({ fontSize, surface })
    const width = drag?.width ?? fontSize * 10 + 2 * pad.x
    const rec: TextRecord = {
      id: newId(),
      type: 'text',
      text: '',
      fontSize,
      width,
      ...(drag && { minHeight: drag.height }),
      angle: 0,
      left: drag?.left ?? (anchor === 'center' ? at.x - width / 2 : at.x - pad.x),
      top: drag?.top ?? (anchor === 'center' ? at.y - fontSize * 0.625 - pad.y : at.y - pad.y),
      ...(surface && { surface }),
    }
    const obj = this.build(rec, () => undefined)
    if (!this.text.isText(obj)) return
    // Slice 8: layout frames as they stand before the text arrives (rules Y24, Y42).
    const standing = this.arranger.standingAll()
    this.canvas.add(obj)
    // Owner first, in the same step that adds it: typing is saved as it happens, so no
    // save may ever see this text without its owner. (Touches no history.)
    // Rule Y47: a text placed by the Text tool inside a layout frame (judged at the press, Y42), or one
    // whose box lands in a layout frame, belongs to no frame while its first edit is open: it is drawn
    // over the cards as on the open canvas, and joins that frame when the edit ends with words in it.
    const pressed = anchor === 'top-left' ? this.layoutFrameAt(drag ? { x: drag.left, y: drag.top } : at, standing) : undefined
    const owner = pressed ?? this.ownerForNew(obj, standing)
    if (owner !== undefined && standing.has(owner)) this.joining = { obj, frameId: owner, ...(anchor === 'top-left' && { point: at }) }
    else setOwner(obj, owner)
    this.canvas.setActiveObject(obj)
    this.text.startEditing(obj)
    this.canvas.requestRenderAll()
    this.syncState()
  }

  /**
   * Decodes the files into media records without touching the canvas, then adds them:
   * at once when the board is at rest, otherwise as soon as the gesture in progress
   * (or, for a clipboard paste, a newer text edit or crop) has settled. `at` is in
   * client (screen) coordinates, e.g. a drop or paste position.
   */
  async addImageFiles(
    files: readonly File[],
    at?: { clientX: number; clientY: number },
    opts: { fromPaste?: boolean; selectionEpoch?: number } = {},
  ) {
    if (!this.editable) {
      if (this.live && this.state.readOnly !== null) this.notify('error', `This board is read-only. ${this.state.readOnly}`)
      else if (!this.live && !this.disposed) this.notify('info', 'The board is still loading. Try again in a moment.')
      // While the offered copy runs (rule O5) an image dropped on the board is not added, and nothing is said.
      return
    }
    const media = files.filter(isSupportedMediaFile)
    const skipped = files.length - media.length
    const failed: string[] = []
    const problems: string[] = []
    const prepared: MediaRecord[] = []
    const rect = this.host.getBoundingClientRect()
    const zoom = this.getViewport().zoom
    const center = at ? screenToScene(this.getViewport(), { x: at.clientX - rect.left, y: at.clientY - rect.top }) : this.viewCenterScene()
    const maxSide = 480 / zoom
    const fromPaste = opts.fromPaste === true
    const selectionEpoch = opts.selectionEpoch ?? this.selectionEpoch

    for (const file of media) {
      if (this.disposed) return
      const offset = prepared.length * (24 / zoom)
      if (isVideoFile(file)) {
        const name = file.name || 'video.mp4'
        const browser = this.place === undefined
        if (file.size > (browser ? VIDEO_IDB_MAX_BYTES : VIDEO_VAULT_MAX_BYTES)) {
          problems.push(browser ? `${name} is larger than 50 MB (open a local folder for videos up to 250 MB)` : `${name} is larger than 250 MB`)
          continue
        }
        this.pendingImageDecodes++
        try {
          const { sourceWidth, sourceHeight, durationSec, poster, posterTimeSec, keyframes } = await this.probeVideo(file)
          if (this.disposed) return
          const assetId = newId()
          const type = file.type.split(';')[0]?.trim().toLowerCase() || (/\.webm$/i.test(name) ? 'video/webm' : 'video/mp4')
          await Promise.all([poster, ...keyframes].map((asset) => this.assets.load(asset)))
          await this.assets.loadVideo({ id: assetId, name, type, bytes: new ArrayBuffer(0), blob: file })
          const scale = fitImageScale(sourceWidth, sourceHeight, maxSide)
          prepared.push({
            id: newId(), type: 'video', assetId, angle: 0, sourceWidth, sourceHeight,
            ...(durationSec && { durationSec }), posterAssetId: poster.id, posterTimeSec,
            keyframeAssetIds: keyframes.map((asset) => asset.id),
            scaleX: scale, scaleY: scale,
            left: center.x - (sourceWidth * scale) / 2 + offset,
            top: center.y - (sourceHeight * scale) / 2 + offset,
          })
        } catch {
          problems.push(`could not read ${name} (unsupported video codec or unreadable file)`)
        } finally {
          this.pendingImageDecodes--
        }
        continue
      }
      try {
        const { asset, el } = await this.decodeImageFile(file)
        if (this.disposed) return
        // Rule 12a: a pasted image the browser calls `image.png` has no name of its own; it is named where it lands.
        if (fromPaste && file.name === 'image.png') this.unnamedPastes.add(asset.id)
        const scale = fitImageScale(el.naturalWidth, el.naturalHeight, maxSide)
        prepared.push({
          id: newId(),
          type: 'image',
          assetId: asset.id,
          angle: 0,
          scaleX: scale,
          scaleY: scale,
          left: center.x - (el.naturalWidth * scale) / 2 + offset,
          top: center.y - (el.naturalHeight * scale) / 2 + offset,
        })
      } catch {
        failed.push(file.name || 'image')
      }
    }
    if (this.disposed) return

    if (prepared.length > 0) {
      const batch: StagedImport = { records: prepared, fromPaste, selectionEpoch, ...(at && { point: center }) }
      if (!this.editable) {
        // The board became read-only while the files were being read.
        this.stagedImports.push(batch)
        this.dropStagedImports()
      } else if (this.busy || (fromPaste && this.isPasteEditBlocked())) {
        this.stagedImports.push(batch) // applied by idle() once the gesture, edit or crop has settled
      } else {
        this.applyImport(batch.records, {
          ...(fromPaste && { fromPaste: true, preserveSelection: selectionEpoch !== this.selectionEpoch || this.hasEditableFocus() }),
          ...(batch.point && { point: batch.point }),
        })
      }
    }
    if (skipped > 0) problems.push(`${skipped} file${skipped === 1 ? ' is' : 's are'} not an image or supported video`)
    if (failed.length > 0) problems.push(`could not read ${failed.join(', ')}`)
    if (problems.length > 0) {
      const text = problems.join('; ')
      this.notify('error', `${text.charAt(0).toUpperCase()}${text.slice(1)}.`)
    }
  }

  private async decodeImageFile(file: File) {
    this.pendingImageDecodes++
    try {
      const asset = await readImageFile(file)
      const el = await this.assets.load(asset)
      return { asset, el }
    } finally {
      this.pendingImageDecodes--
    }
  }

  /**
   * Rule 12a: a pasted `image.png` is named after the board and the frame it landed in, once, as
   * it is added; renaming either or moving the image later leaves the name as it is.
   */
  private namePastedImage(assetId: string, owner: string | undefined) {
    if (!this.unnamedPastes.delete(assetId)) return
    const asset = this.assets.bytes(assetId)
    if (!asset) return
    const frame = owner === undefined ? undefined : this.frameRecords().find((f) => f.id === owner)
    asset.name = `${pastedImageName(this.state.title, frame ? frame.name : null)}.png`
  }

  /** Adds one imported batch as its own history step. Never called from a Fabric callback. */
  private applyImport(records: readonly MediaRecord[], opts: { fromPaste?: boolean; preserveSelection?: boolean; point?: Point } = {}) {
    if (!this.editable || this.busy) return
    if (opts.fromPaste) {
      if (this.isPasteEditBlocked()) return
    } else {
      this.finishEditing() // first, so that text being typed is committed as its own step
    }
    const added: FabricObject[] = []
    // Slice 8: layout frames as they stand before the images arrive (rules Y24, Y43).
    const standing = this.arranger.standingAll()
    const arrivals = new Map<string, FabricObject[]>()
    for (const rec of records) {
      const obj = this.build(rec, (id) => this.assets.get(id))
      if (!obj) continue
      this.canvas.add(obj)
      const owner = this.ownerForNew(obj, standing)
      setOwner(obj, owner) // same synchronous step as the add and the commit
      this.namePastedImage(rec.assetId, owner)
      added.push(obj)
      if (owner !== undefined && standing.has(owner)) arrivals.set(owner, [...(arrivals.get(owner) ?? []), obj])
    }
    if (added.length === 0) return
    // A playback command can follow import immediately, before Fabric's next render.
    const video = added.find(isVideo)
    if (video) this.scene.syncVideo(video)
    // Y43: dropped or pasted at a point, they go in at the place there; otherwise after the rest (M9).
    for (const [frameId, arrived] of arrivals) this.placeArrivals(frameId, arrived, standing.get(frameId)!, opts.point)
    if (!opts.preserveSelection) {
      const epoch = this.selectionEpoch
      this.canvas.discardActiveObject()
      this.selectByIds(added.slice(-1))
      this.selectionEpoch = epoch
    }
    this.canvas.requestRenderAll()
    this.commit()
  }

  /** I1, I2. Check again after decoding. Never put a card onto a board that
   * closed, became read-only or started another gesture while we waited. */
  async placeCapture(
    item: InboxItem, client: Point | undefined, fetchPicture: () => Promise<Blob>,
    fetchVideo?: () => Promise<Omit<ProbedVideo, 'posterTimeSec'>>,
  ): Promise<string | null> {
    const unavailable = 'Finish the current edit and try again.'
    if (!this.canDecide()) return unavailable
    const rect = this.host.getBoundingClientRect()
    const viewport = this.getViewport()
    const at = client ? screenToScene(viewport, { x: client.x - rect.left, y: client.y - rect.top }) : this.viewCenterScene()
    const id = captureCardId(item.id)
    const objects: ObjectRecord[] = []
    if (item.video) {
      if (!fetchVideo) return 'Could not open this video.'
      const { asset, name, type } = item.video
      const { sourceWidth, sourceHeight, durationSec, poster, keyframes } = await fetchVideo()
      if (this.disposed || !this.canDecide()) return unavailable
      await Promise.all([poster, ...keyframes].map(still => this.assets.load(still)))
      await this.assets.loadVideo({
        id: asset, name, type, bytes: new ArrayBuffer(0), url: '/api/stash/video/' + encodeURIComponent(item.id),
      })
      const scale = fitImageScale(sourceWidth, sourceHeight, 480 / viewport.zoom)
      objects.push({
        id, type: 'video', assetId: asset, posterAssetId: poster.id, keyframeAssetIds: keyframes.map(k => k.id),
        sourceWidth, sourceHeight, ...(durationSec && { durationSec }), angle: 0, scaleX: scale, scaleY: scale, left: 0, top: 0,
      })
    } else if (item.image) {
      const { asset, name } = item.image
      let el = this.assets.get(asset)
      if (!el) {
        const blob = await fetchPicture()
        el = await this.assets.load({ id: asset, name, type: blob.type, bytes: await blob.arrayBuffer() })
      }
      const scale = fitImageScale(el.naturalWidth, el.naturalHeight, 480 / viewport.zoom)
      const image: ImageRecord = {
        id, type: 'image', assetId: asset, angle: 0, left: 0, top: 0,
        sourceWidth: el.naturalWidth, sourceHeight: el.naturalHeight, scaleX: scale, scaleY: scale,
      }
      objects.push(image)
      if (item.url) objects.push(newCaption(newId(), image, {
        left: 0, top: 0, right: el.naturalWidth * scale, bottom: el.naturalHeight * scale,
      }, captureMarkdown(item), []))
    }
    if (this.disposed || !this.canDecide()) return unavailable
    this.finishEditing()
    if (!this.canDecide()) return unavailable
    if (this.canvas.getObjects().some(o => idOf(o) === id)) return 'This capture is already on the board.'
    const placed = objects.length
      ? this.addCopies({ scene: { frames: [], objects }, selected: new Set([id]) }, { at, pointed: true, capture: true })
      : this.pasteExternalText(item.text, at, item)
    return placed ? null : 'Could not place this capture. It is still in your Stash.'
  }

  // ---- editing ----------------------------------------------------------------------------

  /** Adds a default-sized frame in the middle of the view (the Frame tool draws one instead). */
  addFrame() {
    if (!this.editable || this.busy) return
    this.finishEditing()
    if (this.state.tool !== 'select') this.switchTool('select')
    const zoom = this.getViewport().zoom
    const width = DEFAULT_FRAME_SCREEN.width / zoom
    const height = DEFAULT_FRAME_SCREEN.height / zoom
    const centre = this.viewCenterScene()
    this.insertFrame({ left: centre.x - width / 2, top: centre.y - height / 2, width, height })
    this.commit()
  }

  /** Reset to the theme sheet, leave the frame transparent or choose a solid fill. */
  setFrameFill(value?: string) {
    const frame = this.layoutTarget()
    if (!frame || this.pan) return
    const fill = frameFill(value)
    const current = frameFillOf(frame)
    if ((value !== undefined && fill === undefined) || fill === current) return
    setFrameFill(frame, fill)
    this.canvas.requestRenderAll()
    this.commit(fill?.startsWith('#') && current?.startsWith('#') ? `frame-fill:${idOf(frame)}` : undefined)
  }

  /** Renames the selected frame. Returns the name actually set, or null when no single frame is selected. */
  renameFrame(raw: string): string | null {
    if (!this.editable || this.busy) return null
    const active = this.canvas.getActiveObject()
    if (!active || active instanceof ActiveSelection || !isFrame(active) || isLocked(active)) return null
    const name = normalizeFrameName(raw)
    if (name === frameNameOf(active)) return name
    const before = this.notes ? this.frameRecords() : []
    setFrameName(active, name)
    if (this.notes) {
      const changes = frameRenames(this.state.title, before, this.frameRecords())
      if (changes.length) this.changeLinkWords(changes, 'local')
    }
    this.canvas.requestRenderAll()
    this.commit(`frame-name:${idOf(active) ?? ''}`)
    return name
  }

  /**
   * Replaces the selection by the selected frames plus the unlocked things they own, so
   * that frame and contents can be moved or scaled together as one multi-selection. A
   * locked member is left out: it follows a move as an unselected member, and a scale
   * leaves it where it is. Nothing for a locked frame. Changes nothing on the board and
   * records no history.
   */
  selectFrameContents() {
    if (!this.editable || this.busy || this.selectionLocked()) return
    const frames = new Set<string>()
    for (const o of this.canvas.getActiveObjects()) if (isFrame(o)) frames.add(idOf(o) ?? '')
    if (frames.size === 0) return
    this.finishEditing()
    const objs = this.canvas.getObjects().filter((o) => !isLocked(o) && (frames.has(idOf(o) ?? '') || frames.has(ownerOf(o) ?? '\u0000')))
    this.canvas.discardActiveObject()
    this.selectByIds(objs)
    this.canvas.requestRenderAll()
  }

  /**
   * Selects an object or frame from the layer list: exactly that one, or (`toggle`) adds it
   * to or removes it from the selection. Changes nothing on the board and records no
   * history, except that leaving a text edit commits what was typed, as everywhere. Inert
   * before the board has loaded, on a read-only board and while a gesture is unsettled.
   * Called from UI handlers, never from a Fabric callback.
   */
  selectLayer(id: string, opts: { toggle?: boolean } = {}) {
    if (!this.editable || this.busy) return
    // A blank text is not part of the scene and is not listed, so it cannot be selected from the list.
    const listed = (o: FabricObject) => !this.text.isBlank(o)
    const target = this.canvas.getObjects().find((o) => idOf(o) === id && listed(o))
    if (!target) return
    this.selectionEpoch++
    this.finishEditing() // commits typed text as its own step; a blank text is discarded
    if (this.state.tool === 'text' || this.state.tool === 'frame' || this.state.tool === 'wire') this.switchTool('select')
    // A selection that contains a locked item contains nothing else: a locked row is always
    // selected alone (a toggle click acts as a plain one), and toggling an unlocked row while
    // a locked item is selected replaces the selection.
    const toggle = opts.toggle === true && !isLocked(target)
    const current = this.canvas.getActiveObjects().filter((o) => listed(o) && !isLocked(o))
    const wanted = new Set(toggle ? (current.includes(target) ? current.filter((o) => o !== target) : [...current, target]) : [target])
    const next = this.canvas.getObjects().filter((o) => wanted.has(o)) // members in canvas z-order
    const active = this.canvas.getActiveObject()
    if (!(next.length === 1 && active === next[0])) {
      // A multi-selection is formed afresh (upright), as everywhere else.
      this.canvas.discardActiveObject()
      this.selectByIds(next)
      this.canvas.requestRenderAll()
    }
    this.syncState()
  }

  deleteSelection() {
    if (!this.editable || this.busy || this.selectionLocked()) return
    this.finishEditing()
    if (this.canvas.getActiveObjects().length === 0 && this.selectedWireId) {
      this.deleteWire(this.selectedWireId)
      return
    }
    this.removeSelection(false)
  }

  /**
   * Removes the selection as one undo step, with the attached captions of removed images (a locked
   * caption stays, detached). Deleting a frame keeps its contents: they become loose (rule O6).
   * `withContents` (Cut) also removes the unlocked contents of selected frames; locked ones stay, loose.
   */
  private removeSelection(withContents: boolean) {
    const objs = this.canvas.getActiveObjects()
    if (objs.length === 0) return
    const doomed = new Set<FabricObject>(objs)
    if (withContents) {
      const frames = new Set(objs.filter(isFrame).map(idOf))
      for (const o of this.canvas.getObjects()) if (!isLocked(o) && ownerOf(o) !== undefined && frames.has(ownerOf(o))) doomed.add(o)
    }
    const deletedImages = new Set([...doomed].filter(isMedia).map(idOf))
    for (const o of this.canvas.getObjects()) {
      const parent = captionOf(o)
      if (parent === undefined || !deletedImages.has(parent)) continue
      if (isLocked(o)) setCaption(o, undefined)
      else doomed.add(o)
    }
    const deletedFrames = new Set<string>()
    for (const o of objs) if (isFrame(o)) deletedFrames.add(idOf(o) ?? '')
    if (deletedFrames.size > 0) {
      for (const o of this.canvas.getObjects()) {
        const owner = ownerOf(o)
        if (owner !== undefined && deletedFrames.has(owner) && !doomed.has(o)) setOwner(o, undefined)
        // A frame that goes takes every link to it: the words become plain, in the same step (rule L10).
        if (!doomed.has(o) && this.text.isText(o)) this.text.dropLinks(o, (frame) => !deletedFrames.has(frame))
      }
    }
    // Visual wires attached to deleted frames or cards (X3) go in the same undo step.
    this.wires = wiresWithout(this.wires, new Set([...deletedFrames, ...[...doomed].map((o) => idOf(o) ?? '')]))
    if (this.selectedWireId && !this.wires.some((w) => w.id === this.selectedWireId)) this.selectedWireId = null
    this.canvas.discardActiveObject()
    this.canvas.remove(...doomed)
    for (const obj of doomed) if (isVideo(obj)) this.videoPool.release(idOf(obj)!)
    this.canvas.requestRenderAll()
    this.deleting = true
    try {
      this.commit()
    } finally {
      this.deleting = false
    }
  }

  /** Selects everything that is not locked. */
  selectAll() {
    if (!this.editable || this.busy) return
    const objs = this.canvas.getObjects().filter((o) => !isLocked(o))
    this.finishEditing()
    this.selectedWireId = null
    this.hoveredWireId = null
    this.hoveredPort = null
    this.hoveredCardId = null
    this.wireClickCandidate = null
    this.canvas.discardActiveObject()
    this.selectByIds(objs)
    this.canvas.requestRenderAll()
  }

  /**
   * The font size of the one selected text (headings keep their ratio). One undo step per text,
   * coalesced. `forText` (the Font size field): only while that text is still the one selected.
   */
  setFontSize(size: number, forText?: string | null) {
    if (forText !== undefined && (forText === null || forText !== this.fontSizeTarget())) return
    this.text.setFontSize(size)
  }

  // ---- visual wires between frames, and between cards (X3) ------------------------------------

  private viewportPointOf(e: MouseEvent): Point {
    const rect = this.host.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }

  /** A picture or text (note cards included) a wire can join (X3): on the canvas, shown, with an id. */
  private isWireCard(o: FabricObject): boolean {
    return !isFrame(o) && o.visible && (isMedia(o) || this.text.isText(o)) && idOf(o) !== undefined
  }

  /** A card's box in viewport pixels, from its scene-space corners, as a frame's outline is found. */
  private cardOutline(o: FabricObject): Box {
    const [zoom = 1, , , , panX = 0, panY = 0] = this.canvas.viewportTransform
    let left = Infinity
    let top = Infinity
    let right = -Infinity
    let bottom = -Infinity
    for (const p of o.getCoords()) {
      left = Math.min(left, p.x)
      top = Math.min(top, p.y)
      right = Math.max(right, p.x)
      bottom = Math.max(bottom, p.y)
    }
    return { left: left * zoom + panX, top: top * zoom + panY, width: (right - left) * zoom, height: (bottom - top) * zoom }
  }

  /** Every end a wire can have, by id: each shown frame (outline and label) and each card (its box). */
  private wireEndsById(): Map<string, WireEnd> {
    const map = new Map<string, WireEnd>()
    const vpt = this.canvas.viewportTransform
    for (const o of this.canvas.getObjects()) {
      const id = idOf(o)
      if (!id) continue
      if (isFrame(o)) {
        if (!o.visible) continue
        const overlay = frameOverlay(o, vpt)
        map.set(id, { kind: 'frame', outline: overlay.outline, label: overlay.label })
      } else if (this.isWireCard(o)) map.set(id, { kind: 'card', outline: this.cardOutline(o) })
    }
    return map
  }

  /** What `id` is as a wire's end, as the canvas holds it now: a frame, a card or nothing a wire can join. */
  private wireEndKind(id: string): WireEnd['kind'] | null {
    const o = this.canvas.getObjects().find((x) => idOf(x) === id)
    if (!o) return null
    if (isFrame(o)) return 'frame'
    return (isMedia(o) || this.text.isText(o)) && !this.text.isBlank(o) ? 'card' : null
  }

  private renderWires(ctx: CanvasRenderingContext2D) {
    if (this.wires.length === 0) return
    const ends = this.wireEndsById()
    const drawn: DrawnWire[] = []
    for (const w of this.wires) {
      const from = ends.get(w.fromFrameId)
      const to = ends.get(w.toFrameId)
      if (!from || !to || from.kind !== to.kind) continue
      drawn.push({
        id: w.id,
        curve: wireCurve(from.outline, w.fromEdge, to.outline, w.toEdge),
        arrow: w.arrow === true,
        selected: this.selectedWireId === w.id,
        hovered: this.hoveredWireId === w.id,
      })
    }
    drawFrameWires(ctx, drawn, this.wirePalette)
  }

  private renderWireOverlay(ctx: CanvasRenderingContext2D) {
    if (!this.editable || this.crop || this.state.handActive) return
    const portFrames: DrawnPortFrame[] = []
    const g = this.gesture
    if (g?.wire) {
      if (!g.wire.dragged) return
      const ends = this.wireEndsById()
      const from = ends.get(g.wire.fromFrameId)
      if (!from) return
      const targetEnd = g.wire.target ? ends.get(g.wire.target.frameId) : undefined
      const target = targetEnd && g.wire.target ? { box: targetEnd.outline, edge: g.wire.target.edge } : null
      const draft: DrawnDraftWire = {
        curve: draftWireCurve(from.outline, g.wire.fromEdge, g.wire.pointer, target),
        snapped: target !== null,
        sourceAnchor: edgeAnchor(from.outline, g.wire.fromEdge),
        targetAnchor: target ? edgeAnchor(target.box, target.edge) : null,
      }
      drawWireControls(ctx, portFrames, draft, this.wirePalette)
      return
    }
    if (this.busy) return
    if (this.state.tool === 'wire') {
      for (const [frameId, end] of this.wireEndsById()) {
        // Every frame shows its ports; a card shows them while the pointer is on it (X3).
        if (end.kind === 'card' && frameId !== this.hoveredCardId) continue
        portFrames.push({
          frameId,
          outline: end.outline,
          ...(end.label && { label: end.label }),
          hoveredEdge: this.hoveredPort?.frameId === frameId ? this.hoveredPort.edge : null,
        })
      }
    } else if (this.state.tool === 'select') {
      const source = this.selectedWireSource()
      if (source) {
        const edges = this.visibleSelectPorts(source.outline, source.label, this.canvas.getObjects())
        if (edges.length > 0) {
          portFrames.push({
            frameId: source.id,
            outline: source.outline,
            ...(source.label && { label: source.label }),
            edges,
            hoveredEdge: this.hoveredPort?.frameId === source.id && edges.includes(this.hoveredPort.edge) ? this.hoveredPort.edge : null,
          })
        }
      }
    }
    drawWireControls(ctx, portFrames, null, this.wirePalette)
  }

  /**
   * The one selected thing that shows connector ports with the Select tool: an unlocked frame, or an
   * unlocked card that is not being typed into (X3). Null for anything else.
   */
  private selectedWireSource(): ({ id: string; obj: FabricObject } & WireEnd) | null {
    const active = this.canvas.getActiveObject()
    if (!active || active instanceof ActiveSelection || isLocked(active)) return null
    const id = idOf(active)
    if (!id) return null
    if (isFrame(active)) {
      const overlay = frameOverlay(active, this.canvas.viewportTransform)
      return { id, obj: active, kind: 'frame', outline: overlay.outline, label: overlay.label }
    }
    if (!this.isWireCard(active) || this.text.isEditing(active) || this.text.isBlank(active)) return null
    return { id, obj: active, kind: 'card', outline: this.cardOutline(active) }
  }

  /**
   * True when an unlocked content object (text or image) or an unlocked frame's label/outline
   * sits at `scenePt`. Used in Select mode so connector dots never intercept or obscure real
   * canvas targets; the dedicated Wire frames tool (`W`) remains a deliberate fallback.
   */
  private portBlockedAt(scenePt: Point, objs: readonly FabricObject[]): boolean {
    if (this.canvas.frameOverlayAt(objs, new FabricPoint(scenePt.x, scenePt.y)) !== undefined) return true
    for (let i = objs.length - 1; i >= 0; i--) {
      const o = objs[i]!
      if (!isFrame(o) && !isLocked(o) && o.visible && boxHolds(o.calcTransformMatrix(), o.width, o.height, scenePt)) return true
    }
    return false
  }

  /** Edges of a selected frame or card whose connector dots are clear of its label and of any unlocked target beneath them. */
  private visibleSelectPorts(outline: Box, label: Box | undefined, objs: readonly FabricObject[]): FrameEdge[] {
    const view = this.getViewport()
    return FRAME_EDGES.filter((edge) => {
      const p = portPosition(outline, edge)
      if (label && p.x >= label.left - 4 && p.x <= label.left + label.width + 4 && p.y >= label.top - 4 && p.y <= label.top + label.height + 4) return false
      return !this.portBlockedAt(screenToScene(view, p), objs)
    })
  }

  private hitWireAt(vp: Point): string | null {
    if (this.wires.length === 0) return null
    const ends = this.wireEndsById()
    const curves: Array<{ id: string; curve: ReturnType<typeof wireCurve> }> = []
    for (const w of this.wires) {
      const from = ends.get(w.fromFrameId)
      const to = ends.get(w.toFrameId)
      if (!from || !to || from.kind !== to.kind) continue
      curves.push({ id: w.id, curve: wireCurve(from.outline, w.fromEdge, to.outline, w.toEdge) })
    }
    return hitWire(curves, vp)
  }

  /**
   * Front-most frame under `vp` (port, outline, label or interior), excluding `excludeFrameId`, with
   * how it was hit: `interior` when only by the inside of its outline.
   */
  private frameWireTargetAt(vp: Point, excludeFrameId?: string): WireTarget | null {
    const vpt = this.canvas.viewportTransform
    const objects = this.canvas.getObjects()
    for (let i = objects.length - 1; i >= 0; i--) {
      const obj = objects[i]!
      if (!isFrame(obj) || !obj.visible) continue
      const frameId = idOf(obj)
      if (!frameId || frameId === excludeFrameId) continue
      const overlay = frameOverlay(obj, vpt)
      const portEdge = hitFramePort(overlay.outline, vp, overlay.label)
      if (portEdge) return { frameId, edge: portEdge, kind: 'frame', port: true }
      if (hitsFrameOverlay(overlay, vp)) return { frameId, edge: nearestEdge(overlay.outline, vp), kind: 'frame', port: false }
      if (containsPoint(overlay.outline, vp)) return { frameId, edge: nearestEdge(overlay.outline, vp), kind: 'frame', port: false, interior: true }
    }
    return null
  }

  /**
   * The card a wire's end is under `vp` (X3), excluding `excludeId`: a port of `portsOf` (the card that
   * shows its ports), else the front-most card whose box holds the point, at the edge nearest it.
   */
  private cardWireTargetAt(vp: Point, excludeId?: string, portsOf?: string | null): WireTarget | null {
    const objects = this.canvas.getObjects()
    if (portsOf && portsOf !== excludeId) {
      const card = objects.find((o) => idOf(o) === portsOf)
      if (card && this.isWireCard(card)) {
        const edge = hitFramePort(this.cardOutline(card), vp)
        if (edge) return { frameId: portsOf, edge, kind: 'card', port: true }
      }
    }
    const point = screenToScene(this.getViewport(), vp)
    for (let i = objects.length - 1; i >= 0; i--) {
      const obj = objects[i]!
      if (!this.isWireCard(obj) || idOf(obj) === excludeId) continue
      // Empty corners of a turned card's bounding box still belong to whatever is behind it.
      if (!boxHolds(obj.calcTransformMatrix(), obj.width, obj.height, point)) continue
      return { frameId: idOf(obj)!, edge: nearestEdge(this.cardOutline(obj), vp), kind: 'card', port: false }
    }
    return null
  }

  /**
   * What a press or the pointer is on with the Wire tool: a frame's port, label or outline, else a card
   * (its port while it shows them, or its box), else the inside of a frame. A card inside a frame is
   * wired as the card; the frame is still wired by its ports, label and outline.
   */
  private wireToolTargetAt(vp: Point): WireTarget | null {
    const frame = this.frameWireTargetAt(vp)
    if (frame && !frame.interior) return frame
    return this.cardWireTargetAt(vp, undefined, this.hoveredCardId) ?? frame
  }

  /** Front-most visible non-frame object whose box holds `p`, locked or not. */
  private frontContentAt(p: Point): FabricObject | undefined {
    const objects = this.canvas.getObjects()
    for (let i = objects.length - 1; i >= 0; i--) {
      const o = objects[i]!
      if (!isFrame(o) && o.visible && boxHolds(o.calcTransformMatrix(), o.width, o.height, p)) return o
    }
    return undefined
  }

  /**
   * Handles a primary press that starts a wire drag (Wire tool on any frame or card, or Select tool on
   * the edge connector port of a selected unlocked frame or card) or selects a wire in Wire tool mode.
   * Returns true when the press was claimed and must not reach Fabric.
   */
  private wirePress(e: MouseEvent): boolean {
    const vp = this.viewportPointOf(e)
    if (this.state.tool === 'wire') {
      const hit = this.wireToolTargetAt(vp)
      if (hit) {
        this.beginWireDrag(hit.frameId, hit.kind, hit.edge, vp)
        return true
      }
      const wireId = this.hitWireAt(vp)
      if (wireId) {
        this.selectWire(wireId)
        return true
      }
      if (this.selectedWireId !== null) {
        this.selectedWireId = null
        this.canvas.requestRenderAll()
        this.syncState()
      }
      return true
    }
    if (this.state.tool === 'select') {
      const source = this.selectedWireSource()
      if (source && !this.handleUnder(source.obj, e)) {
        const objs = this.canvas.getObjects()
        const scenePt = screenToScene(this.getViewport(), vp)
        if (!this.portBlockedAt(scenePt, objs)) {
          const edge = hitFramePort(source.outline, vp, source.label)
          if (edge && this.visibleSelectPorts(source.outline, source.label, objs).includes(edge)) {
            this.beginWireDrag(source.id, source.kind, edge, vp)
            return true
          }
        }
      }
    }
    return false
  }

  /** The end a wire being drawn from a `kind` end snaps to under `vp`: frames join frames, cards cards (X3). */
  private dragTargetAt(vp: Point, fromId: string, kind: WireEnd['kind']): WireTarget | null {
    return kind === 'frame' ? this.frameWireTargetAt(vp, fromId) : this.cardWireTargetAt(vp, fromId)
  }

  private beginWireDrag(fromFrameId: string, fromKind: WireEnd['kind'], fromEdge: FrameEdge, startVp: Point) {
    this.clearFeedback()
    this.wireClickCandidate = null
    this.hoveredPort = null
    this.hoveredCardId = null
    this.hoveredWireId = null
    const move = (ev: MouseEvent) => {
      if (this.gesture !== g || !g.wire) return
      if ((ev.buttons & 1) === 0) {
        this.cancelGesture()
        this.queueIdle()
        return
      }
      const vp = this.viewportPointOf(ev)
      g.wire.pointer = vp
      if (!g.wire.dragged && Math.hypot(vp.x - startVp.x, vp.y - startVp.y) >= WIRE_DRAG_SLOP) {
        g.wire.dragged = true
      }
      g.wire.target = g.wire.dragged ? this.dragTargetAt(vp, fromFrameId, fromKind) : null
      this.canvas.requestRenderAll()
    }
    const up = (ev: MouseEvent) => {
      if (ev.button !== 0 || this.gesture !== g || !g.wire) return
      g.wire.end()
      const vp = this.viewportPointOf(ev)
      g.wire.pointer = vp
      if (!g.wire.dragged && Math.hypot(vp.x - startVp.x, vp.y - startVp.y) >= WIRE_DRAG_SLOP) {
        g.wire.dragged = true
      }
      g.wire.target = g.wire.dragged ? this.dragTargetAt(vp, fromFrameId, fromKind) : null
      if (g.wire.dragged && g.wire.target) {
        g.kind = 'settling'
        const id = g.id
        queueMicrotask(() => this.settle(id))
      } else {
        this.gesture = null
        this.canvas.requestRenderAll()
        this.queueIdle()
      }
    }
    const end = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    const g: Gesture = {
      id: ++this.gestureSeq,
      kind: 'wire',
      base: this.snapshot(),
      wire: { fromFrameId, fromEdge, start: startVp, pointer: startVp, dragged: false, target: null, end },
    }
    this.gesture = g
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    this.canvas.requestRenderAll()
  }

  private settleWire(wire: NonNullable<Gesture['wire']>) {
    if (!wire.target || wire.target.frameId === wire.fromFrameId) return
    const kind = this.wireEndKind(wire.fromFrameId)
    if (kind === null || this.wireEndKind(wire.target.frameId) !== kind) return
    const next: FrameWireRecord = {
      id: newId(),
      fromFrameId: wire.fromFrameId,
      fromEdge: wire.fromEdge,
      toFrameId: wire.target.frameId,
      toEdge: wire.target.edge,
    }
    if (this.wires.some((existing) => sameWireEndpoints(existing, next))) return
    this.wires.push(next)
  }

  private updateWireHover(e: MouseEvent) {
    if (!this.editable || this.busy || this.crop || this.state.handActive) {
      if (this.hoveredPort || this.hoveredWireId || this.hoveredCardId) {
        this.hoveredPort = null
        this.hoveredWireId = null
        this.hoveredCardId = null
        this.canvas.requestRenderAll()
      }
      return
    }
    const vp = this.viewportPointOf(e)
    let nextPort: { frameId: string; edge: FrameEdge } | null = null
    let nextWire: string | null = null
    let nextCard: string | null = null
    if (this.state.tool === 'wire') {
      const hit = this.wireToolTargetAt(vp)
      if (hit?.port) nextPort = { frameId: hit.frameId, edge: hit.edge }
      if (hit?.kind === 'card') nextCard = hit.frameId
      if (!hit) nextWire = this.hitWireAt(vp)
    } else if (this.state.tool === 'select') {
      const objs = this.canvas.getObjects()
      const scenePt = screenToScene(this.getViewport(), vp)
      const source = this.selectedWireSource()
      if (source && !this.handleUnder(source.obj, e) && !this.portBlockedAt(scenePt, objs)) {
        const edge = hitFramePort(source.outline, vp, source.label)
        if (edge && this.visibleSelectPorts(source.outline, source.label, objs).includes(edge)) nextPort = { frameId: source.id, edge }
      }
      if (!nextPort) {
        if (!this.canvas.frameOverlayAt(objs, new FabricPoint(scenePt.x, scenePt.y), true) && !this.frontContentAt(scenePt)) {
          nextWire = this.hitWireAt(vp)
        }
      }
    }
    const portChanged = this.hoveredPort?.frameId !== nextPort?.frameId || this.hoveredPort?.edge !== nextPort?.edge
    const wireChanged = this.hoveredWireId !== nextWire
    const cardChanged = this.hoveredCardId !== nextCard
    if (portChanged || wireChanged || cardChanged) {
      this.hoveredPort = nextPort
      this.hoveredWireId = nextWire
      this.hoveredCardId = nextCard
      if (this.state.tool === 'select') {
        this.canvas.defaultCursor = nextPort ? 'crosshair' : nextWire ? 'pointer' : 'default'
      }
      this.canvas.requestRenderAll()
    }
  }

  /**
   * Creates a visual wire as one undo step: between two frames, or between two cards (X3). Returns the
   * wire id, or null if invalid (a frame and a card, a missing end, itself) or a duplicate.
   */
  addWire(fromFrameId: string, fromEdge: FrameEdge, toFrameId: string, toEdge: FrameEdge, opts: { arrow?: boolean } = {}): string | null {
    if (!this.editable || this.busy || fromFrameId === toFrameId) return null
    this.finishEditing()
    const kind = this.wireEndKind(fromFrameId)
    if (kind === null || this.wireEndKind(toFrameId) !== kind) return null
    const wire: FrameWireRecord = {
      id: newId(),
      fromFrameId,
      fromEdge,
      toFrameId,
      toEdge,
      ...(opts.arrow ? { arrow: true as const } : {}),
    }
    if (this.wires.some((existing) => sameWireEndpoints(existing, wire))) return null
    this.wires.push(wire)
    this.canvas.requestRenderAll()
    this.commit()
    return wire.id
  }

  /** Selects a visual wire (clearing any object selection), or clears wire selection when null. */
  selectWire(id: string | null) {
    if (!this.editable || this.busy) return
    if (id !== null && !this.wires.some((w) => w.id === id)) return
    this.finishEditing()
    if (id !== null) this.canvas.discardActiveObject()
    this.selectedWireId = id
    this.canvas.requestRenderAll()
    this.syncState()
  }

  /** Turns a wire's target arrowhead on or off as one undo step. */
  setWireArrow(id: string, arrow: boolean) {
    if (!this.editable || this.busy) return
    const index = this.wires.findIndex((w) => w.id === id)
    if (index === -1) return
    const current = this.wires[index]!
    if ((current.arrow === true) === arrow) return
    this.finishEditing()
    const next: FrameWireRecord = {
      id: current.id,
      fromFrameId: current.fromFrameId,
      fromEdge: current.fromEdge,
      toFrameId: current.toFrameId,
      toEdge: current.toEdge,
      ...(arrow ? { arrow: true as const } : {}),
    }
    this.wires[index] = next
    this.canvas.requestRenderAll()
    this.commit()
  }

  /** Swaps a wire's source and target endpoints as one undo step. */
  flipWire(id: string) {
    if (!this.editable || this.busy) return
    const index = this.wires.findIndex((w) => w.id === id)
    if (index === -1) return
    const current = this.wires[index]!
    const flipped: FrameWireRecord = {
      id: current.id,
      fromFrameId: current.toFrameId,
      fromEdge: current.toEdge,
      toFrameId: current.fromFrameId,
      toEdge: current.fromEdge,
      ...(current.arrow ? { arrow: true as const } : {}),
    }
    if (this.wires.some((existing, i) => i !== index && sameWireEndpoints(existing, flipped))) return
    this.finishEditing()
    this.wires[index] = flipped
    this.canvas.requestRenderAll()
    this.commit()
  }

  /** Removes a visual wire as one undo step. */
  deleteWire(id: string) {
    if (!this.editable || this.busy) return
    const index = this.wires.findIndex((w) => w.id === id)
    if (index === -1) return
    this.finishEditing()
    this.wires.splice(index, 1)
    if (this.selectedWireId === id) this.selectedWireId = null
    if (this.hoveredWireId === id) this.hoveredWireId = null
    this.canvas.requestRenderAll()
    this.commit()
  }

  // ---- links to frames ------------------------------------------------------------------------

  private linkPicker: (() => void) | null = null
  private wikiFollower: ((sourceId: string, target: WikiTarget) => void) | null = null

  setWikiFollower(follow: ((sourceId: string, target: WikiTarget) => void) | null) {
    this.wikiFollower = follow
  }

  wikiBoard(id: string, file: string): WikiBoard | null {
    return this.live ? wikiBoard(id, file, this.state.title, this.history.current) : null
  }

  /** The UI registers how to open the link picker (Ctrl/Cmd+K, or Link to frame…). */
  setLinkPicker(open: (() => void) | null) {
    this.linkPicker = open
  }

  /** Link to frame… is enabled: one unlocked text whose range, caret or whole box can take a link, on an editable board at rest. */
  canLinkText(): boolean {
    const s = this.state.selection
    return this.editable && !this.busy && s?.kind === 'text' && !s.locked && s.textLinks?.canLink === true
  }

  /**
   * The frame a release follows (rules K1, K2, K5): a primary Ctrl or Cmd click (that modifier alone)
   * that did not move, with the Select tool, on an editable board at rest, whose own target as the canvas
   * decided it is an unlocked text that is not being edited, released over its linked words as the
   * browser hit-tests the card (`linkAt`). Decided from the release event and Fabric's transform for its
   * press; nothing is remembered.
   */
  private followsLinkClick(opt: { e: Event; target?: FabricObject; transform?: Transform | null; isClick?: boolean }): boolean {
    const clicked = this.linkClicked(opt)
    if (!clicked) return false
    if ('wiki' in clicked) {
      this.pressFollowedLink = true
      queueMicrotask(() => this.wikiFollower?.(clicked.source, clicked.wiki))
      return true
    }
    if ('url' in clicked) {
      window.open(clicked.url, '_blank', 'noopener,noreferrer')
      this.pressFollowedLink = true
      return true
    }
    // Once Fabric and the editor have finished with the release: the click has selected the card.
    queueMicrotask(() => {
      if (this.followLink(clicked.frame)) this.pressFollowedLink = true
    })
    return true
  }

  private linkClicked(opt: { e: Event; target?: FabricObject; transform?: Transform | null; isClick?: boolean }): { frame: string } | { url: string } | { wiki: WikiTarget; source: string } | null {
    const { e, transform } = opt
    if (!(e instanceof MouseEvent) || e.button !== 0 || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || !opt.isClick) return null
    if (!this.editable || this.state.tool !== 'select' || this.state.handActive || this.crop) return null
    const g = this.gesture
    if (!transform || transform.action !== 'drag' || transform.actionPerformed || g?.kind !== 'transform' || g.transform !== transform) return null
    const target = transform.target
    if (target !== opt.target || !this.text.isText(target) || isLocked(target) || this.text.isEditing(target)) return null
    // Something locked lying over the words lets the press through, but hides them: nothing is followed.
    if (!this.uncoveredAt(target, e)) return null
    const frame = this.text.linkAt(target, e.clientX, e.clientY)
    if (frame) return { frame }
    const url = this.text.webLinkAt(target, e.clientX, e.clientY)
    if (url && isWebUrl(url)) return { url }
    const source = idOf(target)
    if (!this.wikiFollower || !source) return null
    const card = this.scene.layer.elementOf(source)
    const wiki = card && wikiTargetAt(card, e.clientX, e.clientY)
    return wiki ? { wiki, source } : null
  }

  /** Ctrl/Cmd+K: the picker opens when Link to frame… is enabled; otherwise the key does nothing. */
  private openLinkPicker() {
    this.syncSelection()
    if (this.canLinkText()) this.linkPicker?.()
  }

  /** Links the selected text's range, the link at its caret, or the whole card to a frame of the board (rule L7). */
  setTextLink(frame: string) {
    if (!this.editable || this.busy || !this.frameRecords().some((f) => f.id === frame)) return
    this.text.setLink(frame)
  }

  /** Removes the links of the selected text's range, the link at its caret, or the whole card (rule L8). */
  removeTextLink() {
    if (!this.editable || this.busy) return
    this.text.setLink(null)
  }

  /**
   * Follows a link from the panel (rule L16): leaves a text edit first, as Esc does, keeping what was
   * typed, then jumps to the frame with `jumpToFrame`. Nothing happens while navigation is not possible.
   */
  followLink(frame: string): boolean {
    if (!this.canNavigateIgnoringEdit()) return false
    this.finishEditing()
    return this.jumpToFrame(frame)
  }

  /** The id of the one selected unlocked text, whose size the Font size field sets; null otherwise. */
  fontSizeTarget(): string | null {
    const objs = this.canvas.getActiveObjects()
    const only = objs.length === 1 ? objs[0] : undefined
    return only && this.text.isText(only) && !isLocked(only) ? (idOf(only) ?? null) : null
  }

  /** Gives the keyboard back to the text being edited (its caret or range as they were); false when none is. */
  focusEditedText(): boolean {
    return this.text.focusEdit()
  }

  // ---- text formatting ----------------------------------------------------------------------
  //
  // Every command acts on the one selected text, and only while the board is editable and no
  // gesture is unsettled (see `textAdapter.ts`). While the text is being edited, marks and
  // headings act on the selected range; on a selected box that is not being edited they act on
  // the whole box, as an undo step of its own. None of them changes ownership.

  /** Bold, italic, underline or strikethrough: the selected range, a caret's next characters, or the whole box. */
  toggleMark(mark: Mark) {
    this.text.toggleMark(mark)
  }

  /** Heading level 1 to 3, or 0 for body text. Editing: every line the selection touches (the caret's line). Not editing: every line. */
  setHeading(level: 0 | 1 | 2 | 3) {
    this.text.setHeading(level)
  }

  /** Inline code: the selected range, a caret's next characters, or the whole box. */
  toggleCode() {
    this.text.toggleMark('code')
  }

  /**
   * Bullet list, numbered list, checklist, quote or code block. Editing: the lines the selection
   * touches. Not editing: every line, as one undo step. Off when every line concerned already is one.
   */
  toggleTextBlock(kind: BlockKind) {
    this.text.toggleBlock(kind)
  }

  /** A divider at the caret of the text being edited; nothing on a box that is not being edited. */
  insertTextDivider() {
    this.text.insertDivider()
  }

  /** The font of the selection or whole box, or the next characters typed at a caret. */
  setTextFont(font: FontId) {
    this.text.setFont(font)
  }

  /** The alignment of the whole box, also while it is being edited. The box keeps its position and width. */
  setTextAlign(align: TextAlign) {
    this.text.setAlign(align)
  }

  /** The colour (`#rrggbb`) of the whole box, also while it is being edited. The default ink is stored as no colour. */
  setTextColor(color: string) {
    this.text.setColor(color)
  }

  /**
   * Auto height: the one selected text, which has a fixed height, grows with its words again (its
   * top edge stays). One undo step on a selected box; part of the edit's step while it is edited.
   */
  setTextAutoHeight() {
    this.text.clearHeight()
  }

  /**
   * Paper on or off for the one selected text: the box keeps its centre and grows or shrinks by the
   * padding round its words, which stay exactly where they are. One undo step on a selected box; part
   * of the edit's step while it is edited. It never changes which frame owns the text.
   */
  setTextPaper(on: boolean) {
    this.text.setPaper(on)
  }

  /**
   * Duplicate empty (rules D1 to D7): with exactly one frame selected (locked or not), adds a frame of
   * its size, named as Duplicate names it, owning nothing and moving nothing. It goes 40 units right of
   * the source, top aligned, and steps right past every frame it would overlap. It is selected alone,
   * front-most among frames, as one undo step; the view pans to centre it when it is not entirely visible.
   */
  duplicateFrameEmpty() {
    if (!this.editable || this.busy) return
    this.finishEditing()
    const objs = this.canvas.getActiveObjects()
    const source = objs.length === 1 ? toFrameRecord(objs[0]!) : null
    if (!source) return
    const frames = this.frameRecords()
    const box = { left: source.left + source.width + EMPTY_COPY_GAP, top: source.top, width: source.width, height: source.height }
    const overlaps = (f: FrameRecord) => f.left < box.left + box.width && box.left < f.left + f.width && f.top < box.top + box.height && box.top < f.top + f.height
    // Each step passes the right edge of a frame it overlapped, so this ends within one step per frame.
    for (let step = 0; step <= frames.length; step++) {
      const hit = frames.filter(overlaps)
      if (hit.length === 0) break
      box.left = Math.max(...hit.map((f) => f.left + f.width)) + EMPTY_COPY_GAP
    }
    // Rule Y45: an empty copy keeps the layout and its columns.
    const obj = this.buildFrame({
      id: newId(),
      name: copyName(source.name),
      left: round(box.left),
      top: round(box.top),
      width: source.width,
      height: source.height,
      ...(source.fill !== undefined && { fill: source.fill }),
      ...(source.layout !== undefined && { layout: source.layout }),
      ...(source.columns !== undefined && { columns: source.columns }),
      ...(source.rowSize !== undefined && { rowSize: source.rowSize }),
    })
    this.canvas.insertAt(frames.length, obj)
    this.canvas.discardActiveObject()
    this.canvas.setActiveObject(obj)
    this.canvas.requestRenderAll()
    this.commit()
    this.revealFrame(toFrameRecord(obj) ?? box)
  }

  /**
   * Pans, zoom unchanged, to centre `box` in the part of the canvas a person can see, when it is not
   * entirely inside that part (an ordinary pan). That part is the canvas between the panels that
   * float over its sides (the toolbar at the left, the inspector and the layer list at the right):
   * a frame under a panel is not in view.
   */
  private revealFrame(box: Box) {
    const vp = this.getViewport()
    const { left: clearLeft, right: clearRight, height: h } = this.clearPart()
    const left = box.left * vp.zoom + vp.panX
    const top = box.top * vp.zoom + vp.panY
    if (left >= clearLeft && top >= 0 && left + box.width * vp.zoom <= clearRight && top + box.height * vp.zoom <= h) return
    this.setViewport({ zoom: vp.zoom, panX: (clearLeft + clearRight) / 2 - (box.left + box.width / 2) * vp.zoom, panY: h / 2 - (box.top + box.height / 2) * vp.zoom })
  }

  /**
   * The part of the canvas a person can see: between the panels that float over its sides (the
   * toolbar at the left, the inspector, the layer list and the proposals panel at the right), the
   * canvas's whole height.
   */
  private clearPart(): ClearPart {
    const height = this.canvas.getHeight()
    const host = this.host.getBoundingClientRect()
    let left = 0
    let right = this.canvas.getWidth()
    for (const panel of document.querySelectorAll('.floating.toolbar, .floating.inspector, .floating.layers, .floating.proposals')) {
      if (panel.closest('.float-panel')) continue
      const r = panel.getBoundingClientRect()
      if (r.width === 0 || r.height === 0) continue
      // A horizontal bottom tool dock does not narrow the left or right sides of the canvas.
      if (panel.classList.contains('toolbar') && r.width > r.height) continue
      if (r.left + r.width / 2 < host.left + host.width / 2) left = Math.max(left, r.right - host.left)
      else right = Math.min(right, r.left - host.left)
    }
    if (right <= left) return { left: 0, right: this.canvas.getWidth(), height }
    return { left, right, height }
  }

  /**
   * Agent canvas Slice 4, step 4e (R43): a board opened at an address ending in `#<id>`. Selects the
   * frame, text or image (a caption included) whose id is `id` as a click on its row in the layer list
   * selects it, then, once the panel the selection brings is drawn, moves the view so that its whole
   * box is in the middle of the part of the canvas a person can see (`revealViewport`). A move of the
   * view, remembered as a pan is and never a change to save (rule V1). Gives false, and does nothing,
   * when the board holds no such thing.
   */
  async openAt(id: string): Promise<boolean> {
    const find = () => (this.live ? this.canvas.getObjects().find((o) => idOf(o) === id && !this.text.isBlank(o)) : undefined)
    if (!find()) return false
    this.selectLayer(id) // inert on a read-only board, which only moves its view
    // The inspector the selection brings narrows the part a person can see: wait until it is drawn.
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
    const obj = find()
    if (!obj) return false
    this.scene.syncAllCards({ keepWidth: true }) // text proxies are their cards' current size; changes no record
    this.setViewport(revealViewport(this.boxOfItem(obj), this.getViewport(), this.clearPart()))
    return true
  }

  /** A frame's box, or the upright box round an item as it is drawn, in scene units. */
  private boxOfItem(obj: FabricObject): Rect {
    const frame = toFrameRecord(obj)
    if (frame) return { left: frame.left, top: frame.top, right: frame.left + frame.width, bottom: frame.top + frame.height }
    const xs = obj.getCoords().map((p) => p.x)
    const ys = obj.getCoords().map((p) => p.y)
    return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) }
  }

  /**
   * When `box` (scene units) is not wholly inside the part of the canvas a person can see, moves the view where
   * a board opened at an item's address puts it (`revealViewport`), a move of the view remembered as a pan is.
   */
  private revealBox(box: Rect) {
    const vp = this.getViewport()
    const clear = this.clearPart()
    const [left, top] = [box.left * vp.zoom + vp.panX, box.top * vp.zoom + vp.panY]
    const [right, bottom] = [box.right * vp.zoom + vp.panX, box.bottom * vp.zoom + vp.panY]
    const inView = left >= clear.left && top >= 0 && right <= clear.right && bottom <= clear.height
    if (!inView) this.setViewport(revealViewport(box, vp, clear))
  }

  /** Duplicates selected objects and the contents of selected frames as one undo step. */
  duplicateSelection() {
    if (!this.editable || this.busy || this.selectionLocked() || this.canvas.getActiveObjects().length === 0) return
    this.finishEditing()
    const offset = 24 / this.getViewport().zoom
    this.copyingNotes(() => this.addCopies(this.copySource(), { dx: offset, dy: offset }))
  }

  /**
   * What Duplicate, Copy and Cut take from the board: the selected frames, the selected objects, the
   * contents of selected frames (also ones not selected) and the attached captions of copied images,
   * each exactly once, back to front. `unlockedOnly` (Cut) leaves out every locked thing.
   */
  private copySource(unlockedOnly = false): { scene: Scene; selected: Set<string> } {
    const selected = new Set(this.selectedIds())
    const board = this.snapshot()
    const frames = board.frames.filter((rec) => selected.has(rec.id) && !(unlockedOnly && rec.locked))
    const frameIds = new Set(frames.map((rec) => rec.id))
    const taken = (rec: Scene['objects'][number]) => !(unlockedOnly && rec.locked)
    const chosen = (rec: Scene['objects'][number]) => taken(rec) && (selected.has(rec.id) || (rec.frameId !== undefined && frameIds.has(rec.frameId)))
    const images = new Set(board.objects.filter((rec) => isMediaRecord(rec) && chosen(rec)).map((rec) => rec.id))
    const objects = board.objects.filter((rec) => chosen(rec) || (taken(rec) && rec.type === 'text' && rec.captionOf !== undefined && images.has(rec.captionOf)))
    // A wire comes along when both its ends do: two copied frames, or two copied cards (X3).
    const wires = pruneWires(board.wires ?? [], frameIds, new Set(objects.map((rec) => rec.id)))
    return { scene: { frames, objects, ...(wires.length > 0 && { wires }) }, selected }
  }

  /**
   * Adds copies of `source` as one undo step, by Duplicate's rules: fresh ids, unlocked, a frame's
   * copy named "… copy" and owning the copies of its contents, captions attached to their copied
   * image (one whose image did not come along arrives as ordinary text), image bytes shared, each
   * band's copies in front of it in their order, and the copies of the selected things selected.
   * `place` moves every copy by the same amount: Duplicate's offset, or (a paste) whatever centres
   * the box around them on `at`, staggered off anything of its kind it would sit exactly on.
   * Anything else decides its owner as content placed there does, against the frames that were on
   * the board before (Duplicate: from its source's owner; a paste: as newly created). False when
   * nothing was added.
   */
  private addCopies(source: { scene: Scene; selected: ReadonlySet<string> }, place: { dx: number; dy: number } | { at: Point; pointed?: boolean; capture?: true }): boolean {
    const { scene, selected } = source
    const board = this.snapshot()
    const pasting = 'at' in place
    // Slice 8: layout frames as they stand, before anything is added (rules Y24, Y43, M9).
    const standing = this.arranger.standingAll()
    const copiedOwners = new Map<string, string>()
    // A copy is named "… copy", except a pasted frame whose name no frame on the board has: cut then
    // paste is a move, and the frame keeps its name.
    const names = new Set(board.frames.map((rec) => rec.name))
    const frames = scene.frames.map((rec) => {
      const id = newId()
      copiedOwners.set(rec.id, id)
      const copy = { ...rec, id, name: pasting && !names.has(rec.name) ? rec.name : copyName(rec.name) }
      delete copy.locked
      delete copy.code // a copy gets a code of its own when it is saved (rule L3)
      return copy
    })
    // A paste leaves out an image whose picture this session does not have (Duplicate's always does).
    const sources = scene.objects.filter((rec) => {
      if (rec.type === 'video') {
        return this.assets.videoUrl(rec.assetId) && (!rec.posterAssetId || this.assets.get(rec.posterAssetId)) &&
          (rec.keyframeAssetIds ?? []).every((id) => this.assets.get(id) || this.storedKeyframes.has(id))
      }
      return rec.type === 'text' || this.assets.get(rec.assetId) !== undefined
    })
    const boardFrames = new Set(board.frames.map((f) => f.id))
    const missing = scene.objects.length - sources.length
    // Said, not silent: a picture cut before a reload is gone from this device by the time it is pasted.
    if (missing > 0 && scene.objects.some((rec) => rec.type === 'video' && !sources.includes(rec))) {
      this.notify('error', `Could not paste ${missing} ${missing === 1 ? 'item' : 'items'}. The files are no longer on this board.`)
    } else if (missing > 0) this.notify('error', `${missing === 1 ? 'An image was' : `${missing} images were`} not pasted: ${missing === 1 ? 'it is' : 'they are'} no longer on this board.`)
    const copies = new Map(sources.map((rec) => [rec.id, pasting && place.capture ? rec.id : newId()]))
    const content: FabricObject[] = []
    const selection: FabricObject[] = []
    const owners: Array<{ obj: FabricObject; source: Scene['objects'][number]; copiedOwner: string | undefined }> = []
    for (const rec of sources) {
      // Links keep their frame ids (never a copied frame's); a link to a frame not on the board goes (rule L12).
      const copy = { ...(rec.type === 'text' ? keepLinks(rec, (frame) => boardFrames.has(frame)) : rec), id: copies.get(rec.id)! }
      delete copy.locked
      delete copy.code
      if (copy.type === 'text' && copy.captionOf) {
        const imageId = copies.get(copy.captionOf)
        if (imageId) copy.captionOf = imageId
        else {
          delete copy.captionOf
          delete copy.captionSide
          delete copy.captionPosition
        }
      }
      const obj = this.build(copy, (id) => this.assets.get(id))
      if (!obj) return false // nothing has been added yet
      owners.push({ obj, source: rec, copiedOwner: rec.frameId === undefined ? undefined : copiedOwners.get(rec.frameId) })
      content.push(obj)
      if (selected.has(rec.id)) selection.push(obj)
    }
    if (frames.length === 0 && content.length === 0) return false

    const prevSelection = this.canvas.getActiveObjects()
    const prevWireCount = this.wires.length
    const frameObjects = frames.map((rec) => this.buildFrame(rec))
    const added = [...frameObjects, ...content]
    try {
      this.canvas.discardActiveObject()
      if (frameObjects.length) this.canvas.insertAt(board.frames.length, ...frameObjects)
      // A text proxy has its card's size only once it is on the canvas (the scene layer sizes it when
      // it is added), so the paste's box and every owner are decided after adding, from that size.
      if (content.length) this.canvas.add(...content)
      const { dx, dy } = pasting ? this.pasteOffset(added, place.at, board, place.capture) : place
      for (const obj of added) this.placeObject(obj, round(obj.left + dx), round(obj.top + dy))
      const byReach = this.framesByReach(board.frames, standing)
      const arrivals = new Map<string, FabricObject[]>()
      for (const { obj, source: rec, copiedOwner } of owners) {
        if (captionOf(obj)) continue // a caption takes its image's owner
        if (copiedOwner !== undefined) {
          setOwner(obj, copiedOwner)
          continue
        }
        // M9: a duplicate of a card of a layout frame stays in it, straight after its source, keeping its column.
        if (!pasting && rec.frameId !== undefined && standing.has(rec.frameId)) {
          setOwner(obj, rec.frameId)
          const original = this.canvas.getObjects().find((o) => idOf(o) === rec.id)
          if (original) this.canvas.moveObjectTo(obj, this.canvas.getObjects().indexOf(original) + 1)
          continue
        }
        setOwner(obj, ownerAfterManipulation(pasting ? undefined : rec.frameId, centerOf(obj), byReach, NO_FRAMES))
        // Y44: a copy that does not stay where its source was takes no span or column with it.
        const owner = ownerOf(obj)
        if (owner !== rec.frameId || pasting) setItemLayout(obj, { span: undefined, column: undefined })
        if (owner !== undefined && standing.has(owner)) arrivals.set(owner, [...(arrivals.get(owner) ?? []), obj])
      }
      // Y43: a paste at the pointer lands at that point; anything else that arrives in a layout frame is dealt (M9).
      const pointed = pasting && place.pointed === true ? place.at : undefined
      for (const [frameId, arrived] of arrivals) this.placeArrivals(frameId, this.canvas.getObjects().filter((o) => arrived.includes(o)), standing.get(frameId)!, pointed)
      if (scene.wires?.length) {
        for (const w of scene.wires) {
          // Frames' copies by `copiedOwners`, cards' (X3) by `copies`: a wire joins two of one kind.
          const fromFrameId = copiedOwners.get(w.fromFrameId) ?? copies.get(w.fromFrameId)
          const toFrameId = copiedOwners.get(w.toFrameId) ?? copies.get(w.toFrameId)
          if (!fromFrameId || !toFrameId || fromFrameId === toFrameId) continue
          const copied: FrameWireRecord = {
            id: newId(),
            fromFrameId,
            fromEdge: w.fromEdge,
            toFrameId,
            toEdge: w.toEdge,
            ...(w.arrow && { arrow: true as const }),
          }
          if (!this.wires.some((existing) => sameWireEndpoints(existing, copied))) this.wires.push(copied)
        }
      }
      this.selectByIds([...frameObjects, ...selection])
      this.canvas.requestRenderAll()
      this.commit()
      return true
    } catch {
      const present = new Set(this.canvas.getObjects())
      const stray = added.filter((obj) => present.has(obj))
      if (stray.length) this.canvas.remove(...stray)
      if (this.wires.length > prevWireCount) this.wires.length = prevWireCount
      this.selectByIds(prevSelection)
      this.canvas.requestRenderAll()
      this.syncState()
      return false
    }
  }

  /**
   * Where a paste goes (rule C6): the move that centres the box around `added` as displayed on `at`,
   * then Duplicate's offset (24 / zoom) down and right as many times as needed so that nothing pasted
   * has the top-left corner (within 1 unit) of something of its kind already on the board.
   */
  private pasteOffset(added: readonly FabricObject[], at: Point, board: Scene, capture = false): { dx: number; dy: number } {
    // A drop centres the card itself. Its optional caption sits underneath.
    if (capture) {
      const center = centerOf(added[0]!)
      return { dx: at.x - center.x, dy: at.y - center.y }
    }
    const rects = added.map((o) => o.getBoundingRect())
    const left = Math.min(...rects.map((r) => r.left))
    const top = Math.min(...rects.map((r) => r.top))
    const right = Math.max(...rects.map((r) => r.left + r.width))
    const bottom = Math.max(...rects.map((r) => r.top + r.height))
    const base = { dx: round(at.x - (left + right) / 2), dy: round(at.y - (top + bottom) / 2) }
    const corners = (frames: boolean) => (frames ? board.frames : board.objects).map((r) => ({ x: r.left, y: r.top }))
    const taken = { frames: corners(true), objects: corners(false) }
    const sits = (dx: number, dy: number) =>
      added.some((o) => (isFrame(o) ? taken.frames : taken.objects).some((c) => Math.abs(round(o.left + dx) - c.x) <= 1 && Math.abs(round(o.top + dy) - c.y) <= 1))
    const offset = 24 / this.getViewport().zoom
    let step = 0
    // Every step moves past at least one corner it sat on, so this ends within one step per thing on the board.
    while (step <= board.frames.length + board.objects.length && sits(base.dx + step * offset, base.dy + step * offset)) step++
    return { dx: round(base.dx + step * offset), dy: round(base.dy + step * offset) }
  }

  // ---- copy, cut and paste of board objects ------------------------------------------------

  /**
   * Whether a `copy`, `cut` or `paste` event is the board's (rule C1). Never while a text is edited,
   * when the event comes from a field or from a panel that keeps its own clipboard (the Frame tour,
   * an open Jump or Board map panel: `data-clipboard="own"`), before the board has loaded, on a
   * read-only board, while a gesture is unsettled or while cropping: then the board does nothing,
   * reads nothing and prevents nothing. A panel marked `data-clipboard="selection"` (the Proposals panel,
   * T66) keeps a copy or a cut only while the page's selection holds words and lies inside it; a paste
   * there is always the board's.
   */
  private ownsClipboardEvent(e: ClipboardEvent): boolean {
    if (!this.editable || this.busy || this.crop || this.state.editingText || this.text.editedTarget()) return false
    if (isEditableTarget(e.target)) return false
    if (!(e.target instanceof Element)) return true
    if (e.target.closest('[data-clipboard="own"]')) return false
    const panel = e.type === 'paste' ? null : e.target.closest('[data-clipboard="selection"]')
    return !(panel && this.wordsSelectedIn(panel))
  }

  /** The page's selection holds words, all inside `el`. */
  private wordsSelectedIn(el: Element): boolean {
    const sel = this.host.ownerDocument.getSelection()
    if (!sel || sel.isCollapsed || sel.rangeCount === 0 || sel.toString() === '') return false
    for (let i = 0; i < sel.rangeCount; i++) if (!el.contains(sel.getRangeAt(i).commonAncestorContainer)) return false
    return true
  }

  /**
   * Copy (and Cut, `cut`) with a selection outside an edit: what Duplicate would copy goes on the
   * clipboard as records (`BOARD_CLIPBOARD_TYPE`), with the words of the copied texts as plain text
   * and as Yuriful's own text copy. Nothing selected, or a locked selection, leaves the event and the
   * clipboard alone. A copy changes nothing on the board; a cut then removes what it copied.
   */
  private copyToClipboard(e: ClipboardEvent, cut: boolean) {
    const data = e.clipboardData
    if (!data || !this.ownsClipboardEvent(e) || this.canvas.getActiveObjects().length === 0 || this.selectionLocked()) return
    const source = this.copySource(cut)
    if (source.scene.frames.length + source.scene.objects.length === 0) return
    e.preventDefault()
    data.clearData()
    data.setData(BOARD_CLIPBOARD_TYPE, encodeBoardClipboard(source.scene, [...source.selected]))
    const ids = new Set(source.scene.objects.map((rec) => rec.id))
    const texts = this.canvas
      .getObjects()
      .filter((o) => this.text.isText(o) && ids.has(idOf(o) ?? ''))
      .map((o) => ({ rect: o.getBoundingRect(), rec: toRecord(o) }))
      .sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left)
      .flatMap(({ rec }) => (rec?.type === 'text' ? [rec] : []))
    const words = this.text.clipboardOf(texts)
    if (words) {
      data.setData('text/plain', words.text)
      data.setData('text/html', words.html)
    }
    if (cut) this.removeSelection(true)
  }

  private pasteTargetPoint(): Point {
    const rect = this.host.getBoundingClientRect()
    return this.pointer ? screenToScene(this.getViewport(), { x: this.pointer.x - rect.left, y: this.pointer.y - rect.top }) : this.viewCenterScene()
  }

  /**
   * External plain text pasted onto the board outside an edit: creates one ordinary, selected
   * text box without entering edit mode, preserving newlines and Unicode with no HTML or Markdown
   * parsing, and reusing the pointer/view-centre placement, staggering, frame ownership, undo and
   * persistence of `addCopies`. Oversized or unmeasurable text is refused before mutating the
   * scene with a clear notice and never truncated.
   */
  private pasteExternalText(text: string, at: Point, capture?: InboxItem): boolean {
    if (isBlankTextDoc({ text })) return false
    if (text.length > MAX_EXTERNAL_PASTE_CHARS || countLines(text) > MAX_EXTERNAL_PASTE_LINES) {
      this.notify('error', 'This text is too long to paste into one text box.')
      return false
    }
    const fontSize = this.newTextFontSize()
    const surface = newTextSurface()
    const pad = paperPad({ fontSize, surface })
    const rec: TextRecord = {
      id: capture ? captureCardId(capture.id) : newId(),
      type: 'text',
      text,
      fontSize,
      width: roundPositive(fontSize * 10 + 2 * pad.x),
      angle: 0,
      left: 0,
      top: 0,
      ...(surface && { surface }),
    }
    try {
      const size = this.scene.measureRecord(rec)
      if (!Number.isFinite(size.width) || !Number.isFinite(size.height) || size.width <= 0 || size.height <= 0) {
        this.notify('error', 'Text was not pasted: it could not be added to the board.')
        return false
      }
    } catch {
      this.notify('error', 'Text was not pasted: it could not be added to the board.')
      return false
    }
    const card = capture?.url ? withBlocks(rec, [{ type: 'paragraph', content: [{ text, url: capture.url }] }]) : rec
    const added = this.addCopies({ scene: { frames: [], objects: [card] }, selected: new Set([rec.id]) }, capture ? { at, pointed: true, capture: true } : { at, pointed: this.pointer !== null })
    if (!added) this.notify('error', 'Text was not pasted: it could not be added to the board.')
    return added
  }

  /**
   * Paste outside an edit (rules C5 to C12): the board's own records on the clipboard take
   * precedence and are added as copies (`addCopies`), centred on the pointer when it is over the
   * board, else on the centre of the view; an invalid internal payload stays a no-op. Next,
   * supported image files from `clipboardData.files`/`items` are imported through `addImageFiles`
   * at the pointer or view centre (ignoring any URL/text beside them). Otherwise, external
   * `text/plain` creates one ordinary selected text box with the same placement, frame ownership,
   * limits, undo and persistence. Blank/unsupported data or a held key's repeat adds nothing.
   */
  private pasteFromClipboard(e: ClipboardEvent) {
    const data = e.clipboardData
    if (!data || !this.ownsClipboardEvent(e)) return
    const raw = data.getData(BOARD_CLIPBOARD_TYPE)
    if (raw || data.types.includes(BOARD_CLIPBOARD_TYPE)) {
      if (!raw) return
      e.preventDefault()
      if (this.keyRepeating) return
      const read = decodeBoardClipboard(raw)
      if (!read) return
      this.copyingNotes(() => this.addCopies(read, { at: this.pasteTargetPoint(), pointed: this.pointer !== null }))
      return
    }
    const media = clipboardMediaFiles(data)
    if (media.length > 0) {
      e.preventDefault()
      if (this.keyRepeating) return
      const at = this.pointer ? { clientX: this.pointer.x, clientY: this.pointer.y } : undefined
      void this.addImageFiles(media, at, { fromPaste: true, selectionEpoch: this.selectionEpoch })
      return
    }
    const plain = data.getData('text/plain')
    if (!plain || plain.trim() === '') return
    e.preventDefault()
    if (this.keyRepeating) return
    if (plain.length > MAX_EXTERNAL_PASTE_CHARS * 2) {
      this.notify('error', 'This text is too long to paste into one text box.')
      return
    }
    const text = plain.replace(/\r\n?/g, '\n')
    this.pasteExternalText(text, this.pasteTargetPoint())
  }

  private layoutBounds(objects: readonly FabricObject[]) {
    return objects.map((o) => {
      const { left, top, width, height } = o.getBoundingRect()
      return { left, top, right: left + width, bottom: top + height }
    })
  }

  private layoutItems(objects: readonly FabricObject[]): FabricObject[] {
    const ids = new Set(objects.map(idOf))
    return objects.filter((o) => {
      const imageId = captionOf(o)
      return !imageId || !ids.has(imageId)
    })
  }

  /** Translates each selected object independently, leaving its shape and stacking alone. */
  layoutSelection(op: Layout) {
    if (!this.editable || this.busy || this.selectionLocked() || this.canvas.getActiveObjects().length < 2) return
    if (this.holdsLayoutCard(this.canvas.getActiveObjects())) return // decision 5
    this.finishEditing()
    const standing = this.arranger.standingAll()
    const selected = new Set(this.canvas.getActiveObjects())
    const all = this.canvas.getObjects()
    const members = this.layoutItems(all.filter((o) => selected.has(o))) // stable distribution order for tied bounds
    const offsets = layoutOffsets(this.layoutBounds(members), op)
    if (!offsets) return
    const moves = new Map<FabricObject, number>()
    const frameMoves = new Map<string, number>()
    members.forEach((o, i) => {
      const delta = offsets.amounts[i]!
      if (delta === 0) return
      moves.set(o, delta)
      if (isFrame(o)) frameMoves.set(idOf(o) ?? '', delta)
    })
    if (moves.size === 0) return

    const base = this.snapshot()
    this.canvas.discardActiveObject() // members now have absolute coordinates
    for (const o of all) {
      const owner = ownerOf(o)
      const delta = moves.get(o) ?? (selected.has(o) || owner === undefined ? undefined : frameMoves.get(owner))
      if (delta === undefined) continue
      this.placeObject(o, o.left + (offsets.axis === 'x' ? delta : 0), o.top + (offsets.axis === 'y' ? delta : 0))
    }
    const moved = [...moves.keys()]
    this.detachTransformedCaptions(base, moved)
    this.applyOwnership(base, moved, standing)
    this.selectByIds([...selected])
    this.canvas.requestRenderAll()
    this.commit()
  }

  arrange(op: LayerOp) {
    if (!this.editable || this.busy || this.selectionLocked()) return
    this.finishEditing()
    const objs = this.canvas.getActiveObjects()
    if (objs.length === 0) return
    const all = this.canvas.getObjects()
    const byId = new Map(all.map((o) => [idOf(o) ?? '', o] as const))
    // Frames and content are reordered within their own bands: a frame never rises above content.
    const next = reorderLayered(this.layeredOrder(), new Set(this.selectedIds()), op)
    this.canvas.discardActiveObject()
    ;[...next.frames, ...next.objects].forEach((id, index) => {
      const o = byId.get(id)
      if (o) this.canvas.moveObjectTo(o, index)
    })
    this.selectByIds(objs.filter((o) => this.canvas.getObjects().includes(o)))
    this.canvas.requestRenderAll()
    this.commit()
  }

  /** Re-checks the live stack for both the insertion preview and the eventual drop. */
  private layerMove(sourceId: string, targetId: string, side: LayerDropSide) {
    if (!this.editable || this.busy || sourceId === targetId) return null
    const all = this.canvas.getObjects()
    const listed = (o: FabricObject) => !this.text.isBlank(o)
    const sourceIndex = all.findIndex((o) => idOf(o) === sourceId && listed(o))
    const targetIndex = all.findIndex((o) => idOf(o) === targetId && listed(o))
    const source = all[sourceIndex]
    const target = all[targetIndex]
    if (!source || !target || isLocked(source) || isFrame(source) !== isFrame(target)) return null
    // The canvas stack is back-to-front, and moveObjectTo removes the source before inserting.
    const index = targetIndex + (side === 'before' ? 1 : 0) - (sourceIndex < targetIndex ? 1 : 0)
    return index === sourceIndex ? null : { source, index }
  }

  canMoveLayer(sourceId: string, targetId: string, side: LayerDropSide): boolean {
    return this.layerMove(sourceId, targetId, side) !== null
  }

  /** Moves just the grabbed row. Selection and ownership are independent of stacking. */
  moveLayer(sourceId: string, targetId: string, side: LayerDropSide) {
    if (!this.canMoveLayer(sourceId, targetId, side)) return
    this.finishEditing()
    const move = this.layerMove(sourceId, targetId, side)
    if (!move) return
    const active = this.canvas.getActiveObject()
    const members = active instanceof ActiveSelection && active.getObjects().includes(move.source) ? new Set(active.getObjects()) : null
    if (members) this.canvas.discardActiveObject()
    this.canvas.moveObjectTo(move.source, move.index)
    if (members) this.selectByIds(this.canvas.getObjects().filter((o) => members.has(o)))
    this.canvas.requestRenderAll()
    this.commit()
  }

  /** The selection holds a locked item (and so, by the selection rule, only that item). */
  private selectionLocked(): boolean {
    return this.canvas.getActiveObjects().some(isLocked)
  }

  /**
   * Locks (or unlocks) every selected item. Leaving a text edit comes first and commits typed
   * text as its own step (a blank text is discarded, and then there may be nothing left to
   * lock). One history step when something changes; none, and no save, when nothing does.
   * A single item stays selected (its handles go or come back); a locked multi-selection is
   * cleared, because a selection that contains a locked item contains nothing else. Never
   * changes position, size, stacking or ownership.
   */
  setSelectionLocked(locked: boolean) {
    if (!this.editable || this.busy) return
    this.finishEditing()
    const objs = this.canvas.getActiveObjects().filter((o) => !this.text.isBlank(o))
    const changing = objs.filter((o) => isLocked(o) !== locked)
    if (changing.length === 0) return
    for (const o of changing) setLocked(o, locked)
    if (locked && this.canvas.getActiveObject() instanceof ActiveSelection) this.canvas.discardActiveObject()
    this.canvas.requestRenderAll()
    this.commit()
  }

  /** `Ctrl/Cmd+Shift+L`: a single locked selection is unlocked; any other selection is locked. */
  private toggleSelectionLock() {
    const objs = this.canvas.getActiveObjects()
    if (objs.length === 0) return
    this.setSelectionLocked(!(objs.length === 1 && isLocked(objs[0] as FabricObject)))
  }

  /**
   * The padlock on a layer row: locks or unlocks that one item, whether or not it is selected.
   * Locked while part of a multi-selection, it leaves the selection and the rest stays
   * selected; as the single selection it stays selected. Unlocking never changes the
   * selection. Ends a text edit first, like every command. One history step.
   */
  toggleLayerLock(id: string) {
    if (!this.editable || this.busy) return
    // A blank text is not part of the scene and is not listed, so it has no padlock.
    const listed = (o: FabricObject) => !this.text.isBlank(o)
    const target = this.canvas.getObjects().find((o) => idOf(o) === id && listed(o))
    if (!target) return
    this.finishEditing() // commits typed text as its own step
    const locked = !isLocked(target)
    setLocked(target, locked)
    const active = this.canvas.getActiveObject()
    if (locked && active instanceof ActiveSelection && active.getObjects().includes(target)) {
      const rest = active.getObjects().filter((o) => o !== target && listed(o))
      this.canvas.discardActiveObject()
      this.selectByIds(rest)
    }
    this.canvas.requestRenderAll()
    this.commit()
  }

  /**
   * A decoded picture as a URL an <img> can show: the cached element's own object URL, so a
   * thumbnail costs no extra decoding or memory. Undefined until the picture has decoded.
   */
  assetPreviewSrc(assetId: string): string | undefined {
    return this.assets.get(assetId)?.src || undefined
  }

  /**
   * The picture each image row of the layer list shows, by layer id. Read once per change of the
   * list (not per row), so it walks the board once. Texts and frames are skipped before their
   * record is built.
   */
  layerPreviewSources(): ReadonlyMap<string, string> {
    const out = new Map<string, string>()
    if (this.disposed) return out
    for (const o of this.canvas.getObjects()) {
      if (isFrame(o) || textDataOf(o)) continue
      const rec = toRecord(o)
      if (!rec || !isMediaRecord(rec)) continue
      const assetId = rec.type === 'video' ? rec.posterAssetId : rec.assetId
      const src = assetId && this.assetPreviewSrc(assetId)
      if (src) out.set(rec.id, src)
    }
    return out
  }

  undo() {
    if (!this.editable || this.busy) return
    if (this.text.stepEdit('undo')) return // a step of the text being edited; the edit stays open
    this.finishEditing()
    const scene = this.history.undo()
    if (scene) this.restoreHistory(scene)
  }

  redo() {
    if (!this.editable || this.busy) return
    if (this.text.stepEdit('redo')) return
    this.finishEditing()
    const scene = this.history.redo()
    if (scene) this.restoreHistory(scene)
  }

  private restoreHistory(scene: Scene) {
    this.applyRecords(scene)
    // Rule Y48: layout frames are arranged again, with no step of their own. Every step is recorded
    // arranged (Y20) and arranging twice changes nothing (Y14), so this moves something only when what
    // is not in the history changed since: a note's words (N1) or a font loaded since.
    this.rearrangeLaidOut()
    this.autosaver.markDirty()
    if (this.state.notice?.undo) this.setState({ notice: null })
    this.notes?.cardsChanged('history')
    this.syncState()
  }

  /** Opening a panel with its own fields leaves a canvas edit, like other chrome commands. */
  prepareAppearance(): boolean {
    if (!this.editable || this.busy) return false
    this.finishEditing()
    return true
  }

  /** Appearance is live board metadata, independent of object undo and redo. */
  setBoardStyle(style: BoardStyle) {
    if (!this.editable || this.busy) return
    const next = boardStyle(style)
    const current = this.state.appearance
    if (!next || sameBoardStyle(next, current.style ?? DEFAULT_BOARD_STYLE)) return
    this.saveAppearance(boardAppearance({ ...current, style: next }))
  }

  addAppearancePreset(rawName: string): boolean {
    if (!this.editable || this.busy) return false
    const name = normalizePresetName(rawName)
    const current = this.state.appearance
    const presets = current.presets ?? []
    if (!name || presets.some((p) => p.name.toLowerCase() === name.toLowerCase())) return false
    this.saveAppearance(boardAppearance({ ...current, presets: [...presets, { name, style: current.style ?? { ...this.studioCanvasStyle } }] }))
    return true
  }

  removeAppearancePreset(name: string) {
    if (!this.editable || this.busy) return
    const current = this.state.appearance
    if (!current.presets?.some((p) => p.name === name)) return
    this.saveAppearance(boardAppearance({ ...current, presets: current.presets.filter((p) => p.name !== name) }))
  }

  private saveAppearance(appearance: BoardAppearance | undefined) {
    this.setState({ appearance: appearance ?? {} })
    this.autosaver.markDirty()
  }

  setTitle(raw: string) {
    if (!this.editable) return this.state.title
    const title = normalizeTitle(raw)
    if (title === this.state.title) return title
    this.setState({ title })
    this.autosaver.markDirty()
    return title
  }

  // ---- viewport ------------------------------------------------------------------------------

  getViewport(): Viewport {
    const v = this.canvas.viewportTransform
    return { zoom: v[0], panX: v[4], panY: v[5] }
  }

  private setViewport(vp: Viewport, persist = true, jumpReturn?: Viewport | null) {
    const changed = !sameViewport(vp, this.getViewport())
    if (jumpReturn !== undefined || changed) this.jumpReturn = jumpReturn ?? null
    this.canvas.setViewportTransform([vp.zoom, 0, 0, vp.zoom, vp.panX, vp.panY])
    this.feedback.edgePan.replay()
    this.canvas.requestRenderAll()
    this.setState({ viewport: vp, jumpReturns: this.jumpReturn !== null })
    if (!changed || !persist || !this.state.ready || this.viewer) return
    // Rules V1 to V6: a store that keeps the view outside the board (a vault) remembers it at once,
    // and the view is not a change to save; a read-only tab remembers none. Without one (the
    // browser's own store), the view is part of the board and is saved like any change (rule V7).
    if (this.store.saveView) {
      if (this.editable) this.store.saveView(this.getViewport())
    } else this.autosaver.markDirty()
  }

  zoomBy(factor: number) {
    if (!this.live) return
    const vp = this.getViewport()
    const center = { x: this.canvas.getWidth() / 2, y: this.canvas.getHeight() / 2 }
    this.setViewport(zoomAround(vp, center, vp.zoom * factor))
  }

  resetZoom() {
    if (!this.live) return
    const center = { x: this.canvas.getWidth() / 2, y: this.canvas.getHeight() / 2 }
    this.setViewport(zoomAround(this.getViewport(), center, 1))
  }

  fit() {
    if (!this.live) return
    this.scene.syncAllCards({ keepWidth: true }) // text proxies are their cards' current size; Fit changes no record
    let bounds: Rect | null = null
    for (const obj of this.canvas.getObjects()) {
      for (const p of obj.getCoords()) {
        bounds = bounds
          ? { left: Math.min(bounds.left, p.x), top: Math.min(bounds.top, p.y), right: Math.max(bounds.right, p.x), bottom: Math.max(bounds.bottom, p.y) }
          : { left: p.x, top: p.y, right: p.x, bottom: p.y }
      }
    }
    this.setViewport(fitViewport(bounds, { width: this.canvas.getWidth(), height: this.canvas.getHeight() }))
  }

  private frameDestinations(): readonly FrameDestination[] {
    const scene = this.history.current
    if (scene !== this.destinationScene) {
      this.destinationScene = scene
      const next = collectFrameDestinations(scene)
      if (!valuesEqual(next, this.state.frameDestinations)) return next
    }
    return this.state.frameDestinations
  }

  canNavigateFrames(): boolean {
    return this.canNavigateIgnoringEdit() && !this.state.editingText
  }

  private canNavigateIgnoringEdit(): boolean {
    return this.live && !this.busy && !this.primaryDown && !this.pan && !this.crop && !this.spaceHeld && !this.layerPressActive
  }

  jumpToFrame(id: string): boolean {
    if (!this.canNavigateFrames()) return false
    const frame = this.state.frameDestinations.find((entry) => entry.id === id)
    if (!frame) return false
    const current = this.getViewport()
    const fitted = fitViewport(frame.bounds, this.state.canvasSize)
    if (sameViewport(current, fitted)) return true
    const start = this.jumpReturn ?? current
    this.setViewport(fitted, true, sameViewport(start, fitted) ? null : start)
    return true
  }

  returnFromJump(): boolean {
    if (!this.canNavigateFrames() || !this.jumpReturn) return false
    this.setViewport(this.jumpReturn, true, null)
    return true
  }

  /** Capture a settled scene. Each stop renders on its own detached canvas. */
  startFrameTour(): FrameTourSession | null {
    const focused = document.activeElement
    if (!this.canNavigateFrames() || this.pendingImageDecodes > 0 || this.stagedImports.length || this.stagedReplacements.length ||
      focused?.closest('input, textarea, select, [contenteditable="true"]')) return null

    const selectedIds = new Set(this.canvas.getActiveObjects().filter(isFrame).flatMap((object) => idOf(object) ?? []))
    const scene = this.history.current
    const host = this.host.getBoundingClientRect()
    const view = window.visualViewport
    const left = (view?.offsetLeft ?? 0) - host.left
    const top = (view?.offsetTop ?? 0) - host.top
    const frames = frameTourPath(this.state.frameDestinations, selectedIds, this.getViewport(), {
      left: Math.max(0, left),
      top: Math.max(0, top),
      right: Math.min(this.state.canvasSize.width, left + (view?.width ?? window.innerWidth)),
      bottom: Math.min(this.state.canvasSize.height, top + (view?.height ?? window.innerHeight)),
    })
    const frameIds = new Set(frames.map(({ id }) => id))
    let rendering = Promise.resolve()
    return {
      frames,
      renderFrame: (id, signal) => {
        const preview = rendering.then(() => {
          signal.throwIfAborted()
          if (this.disposed || !frameIds.has(id)) throw new Error('The tour frame is unavailable.')
          const getImage = (assetId: string) => this.assets.get(assetId)
          // The bitmap comes from the same cards the scene layer draws (plan Section 10). A card that
          // even the box the preview builds for it (as the layer knows it) keeps outside the frame
          // is not laid out again.
          const dom = this.scene
          const cardSize = (rec: TextRecord) => dom.builtCardBound(rec)
          return renderFrameToCanvas(scene, id, { getImage, measurer: dom.layer.measurer, cardSize }).then((canvas) => canvas.toDataURL('image/png'))
        })
        rendering = preview.then(() => undefined, () => undefined)
        return preview
      },
    }
  }

  /**
   * Rule L7 (Spike 0 S4): each changed frame drawn at half scale, at most 1600 pixels on its longer side,
   * its photos decoded away from the page at that size, encoded as WebP with `toBlob`. Waits while a
   * gesture, a text edit, a crop or a photo still decoding is under way. A frame with a photo that has
   * neither its decoded image nor its bytes is drawn after a later save.
   */
  private createPreviewCapture(save: (frameId: string, blob: Blob, revision: string) => Promise<void>): PreviewCapture {
    return new PreviewCapture({
      save,
      isBusy: () => this.disposed || this.gesture !== null || this.pan !== null || this.crop !== null || this.state.editingText || this.pendingImageDecodes > 0,
      render: async (scene, frame) => {
        if (this.disposed) return null
        const size = frameBitmapSize(frame, 1600, 0.5)
        const area = { left: frame.left, top: frame.top, right: frame.left + frame.width, bottom: frame.top + frame.height }
        const bytes = (id: string) => {
          const stored = this.assets.bytes(id)
          return stored && new Blob([stored.bytes], { type: stored.type })
        }
        const images = await decodeRegionImages(scene, area, size.width / frame.width, { getImage: (id) => this.assets.get(id), bytes })
        try {
          if (images.missing > 0 || this.disposed) return null
          const dom = this.scene
          const canvas = await renderFrameToCanvas(scene, frame.id, { getImage: images.getImage, size, measurer: dom.layer.measurer, cardSize: (rec) => dom.builtCardBound(rec) })
          return await canvasToWebpBlob(canvas, 0.8)
        } finally {
          images.close()
        }
      },
    })
  }

  // ---- live link (Slice 6 plan, L8 and L10) ------------------------------------------------------

  /** Rule L10: the label pills of the frames and cards that have codes, where the canvas draws them now. */
  private renderLabels() {
    const on = this.labelsShown && this.live
    const items = on
      ? this.canvas.getObjects().flatMap((obj) => {
          const id = idOf(obj)
          const code = id === undefined ? undefined : this.codes.get(id)
          return id !== undefined && code !== undefined && obj.visible !== false && !this.text.isBlank(obj) ? [{ id, code, corners: sceneCorners(obj) }] : []
        })
      : []
    this.labels.render(on, items, this.canvas.viewportTransform, this.state.canvasSize)
  }

  /** The part of the board in view, in scene units. */
  private viewRect(): Rect {
    const vp = this.getViewport()
    const { width, height } = this.state.canvasSize
    const a = screenToScene(vp, { x: 0, y: 0 })
    const b = screenToScene(vp, { x: width, y: height })
    return { left: a.x, top: a.y, right: b.x, bottom: b.y }
  }

  /** Every frame and card on the canvas with its upright box in the scene, back to front, as drawn (rule D6). */
  private liveItems(): RegionItem[] {
    return this.canvas.getObjects().flatMap((obj) => {
      const id = idOf(obj)
      if (id === undefined || this.text.isBlank(obj)) return []
      const kind: 'frame' | 'image' | 'text' = isFrame(obj) ? 'frame' : isMedia(obj) ? 'image' : 'text'
      const code = this.codes.get(id)
      const name = kind === 'frame' ? frameNameOf(obj) : undefined
      return [{ id, kind, box: boxOf(sceneCorners(obj)), ...(code !== undefined && { code }), ...(name !== undefined && { name }) }]
    })
  }

  // Read scene transforms after Fabric paints, including a held multi-selection.
  watchAnnotations(draw: () => void) {
    this.canvas.on('after:render', draw)
    return () => { this.canvas.off('after:render', draw) }
  }

  annotationView(withTargets: boolean, focused?: string) {
    const images = new Map<string, ImageRecord>()
    for (const obj of this.canvas.getObjects()) {
      if (!isImage(obj) || (!withTargets && !hasImagePins(obj) && (!focused || idOf(obj) !== focused))) continue
      const rec = toRecord(obj)
      if (rec?.type !== 'image') continue
      const size = imageSizeOf(obj)
      images.set(rec.id, { ...rec, sourceWidth: size.width, sourceHeight: size.height })
    }
    return { images, items: withTargets ? this.liveItems() : [], vp: this.getViewport() }
  }

  annotationSelection() {
    if (!canDecideIn(this.state)) return []
    this.finishEditing()
    return this.selectedIds()
  }

  async setDirectEdits(enabled: boolean): Promise<boolean> {
    if (!this.editable || !this.state.agentBoard || !this.store.setDirectEdits || this.state.directEditsBusy) return false
    const version = this.directEditsVersion
    this.setState({ directEditsBusy: true })
    try {
      const directEdits = await this.store.setDirectEdits(enabled)
      if (version === this.directEditsVersion) {
        this.directEditsVersion++
        this.setState({ directEdits })
      }
      return true
    } catch (error) {
      if (!this.disposed) this.notify('error', error instanceof Error && error.message ? error.message : 'Couldn’t change direct edits.')
      return false
    } finally {
      this.setState({ directEditsBusy: false })
    }
  }

  /** A note's words are on their way to its file. The board can be saved before they are there. */
  private savingNotes(): boolean {
    return !this.viewer && this.notes?.saving === true
  }

  /** Closing the tab could lose a note's words, also those of a note nobody waits for any more. A read-only board writes none. */
  private losingNotes(): boolean {
    return !this.viewer && this.state.readOnly === null && this.notes?.unwritten === true
  }

  private isLiveBusy(): boolean {
    const field = document.activeElement
    return !this.live || this.state.readOnly !== null || this.state.copyOffer?.copying === true ||
      this.autosaver.hasUnsavedChanges || this.savingNotes() || this.deciding !== null || this.state.gesturing || this.state.editingText || this.state.cropping ||
      (field instanceof HTMLInputElement && field.hasAttribute(SETTLE_ON_LEAVE))
  }

  /** True when `message` directly advances this tab's current revision without skipping any intermediate write. */
  private matchesCurrentBase(targetRev: string, base?: string): boolean {
    const start = this.store.currentRev?.()
    // A viewer has nothing of its own to protect: it takes any newer board, also after missing one.
    if (this.viewer) return this.viewer.revision !== targetRev
    if (start === undefined) return true
    if (start === null || start === targetRev) return false
    return base === undefined || base === start
  }

  private flushDeferredExternal(): void {
    if (this.disposed || this.externalSync || !this.deferredExternal || this.isLiveBusy()) return
    const next = this.deferredExternal
    if (next === UNTOLD) return void this.lookForNewerBoard()
    this.deferredExternal = null
    this.pendingExternal = next
    this.externalSync = this.syncExternalBoards()
  }

  externalBoardChanged(message: LiveBoardMessage): void {
    if (!this.live || this.state.readOnly !== null || this.state.copyOffer?.copying === true || !this.store.isBoard?.(message.boardId)) return
    if (message.rev === undefined) {
      if (message.directEdits !== undefined) {
        this.directEditsVersion++
        this.setState({ directEdits: message.directEdits })
      }
      return
    }
    this.deferredExternal = null
    this.pendingExternal = message
    if (!this.externalSync) this.externalSync = this.syncExternalBoards()
  }

  /**
   * The live link is back after a break. A newer board in the folder is taken as if it had been told of, and then
   * what changed in its notes: their words are saved with the board, so that must be the newest by then.
   * False when it is not known whether something was missed: a read failed, or the tab is being edited. Until then
   * the board can be edited. A save of it is taken if nothing was missed, and otherwise refused with the reason.
   */
  async lookForNewerBoard(): Promise<boolean> {
    if (this.viewer) return true
    while (this.externalSync) await this.externalSync
    if (this.disposed || this.state.readOnly !== null) return true
    if (!this.live) return false
    this.caughtUp = false
    this.deferredExternal = null
    this.pendingExternal = UNTOLD
    await (this.externalSync = this.syncExternalBoards())
    if (this.disposed || this.state.readOnly !== null) return true
    return this.caughtUp && this.rereadNotes()
  }

  private async syncExternalBoards() {
    try {
      while (this.pendingExternal) {
        const message = this.pendingExternal
        this.pendingExternal = null
        await this.takeExternalBoard(message)
      }
    } finally {
      this.externalSync = null
      if (!this.disposed && this.state.syncingExternal) this.setState({ syncingExternal: false })
      this.flushDeferredExternal()
    }
  }

  private async takeExternalBoard(message: LiveBoardMessage) {
    /** Nothing told of a newer board. It is asked for, and most often there is none, so the board is not locked meanwhile. */
    const untold = message === UNTOLD && !this.viewer
    const before = this.state.save
    const version = this.directEditsVersion
    // Even a save that started and finished during the read invalidates that read.
    const ownWords = () => !this.viewer && this.notes?.hasLocalChanges()
    const current = () => this.state.save === before && !this.isLiveBusy() && this.autosaver.canAdopt && !ownWords()
    // Retain the update when the tab is only transiently busy (e.g. title focused, drag/crop, a note being written) so
    // cancelling or blurring without saving still adopts the live revision instead of leaving a stale base.
    const later = () => {
      if (this.isLiveBusy() && !this.autosaver.hasUnsavedChanges && (untold || (message.rev && this.matchesCurrentBase(message.rev, message.base)))) {
        this.deferredExternal = message
      }
    }
    if (!current()) return later()
    if (message.rev && !this.matchesCurrentBase(message.rev, message.base)) return
    if (!this.state.syncingExternal && !untold) this.setState({ syncingExternal: true })
    let prepared = false
    let decodeFailed = false
    // A viewer keeps the board it shows and asks again later (`catchUp`); it has no save to turn off.
    const failed = () => {
      if (current() && !this.viewer) this.enterReadOnly('This board was updated, but its new files could not be loaded. Reload to see the latest version.', true)
    }
    const prepare = async (board: LoadedBoard) => {
      if (!current()) return false
      if (this.viewer && board.token.kind === 'rev' && !this.matchesCurrentBase(board.token.rev)) {
        this.caughtUp = true
        return false
      }
      if (untold) {
        if (board.token.kind === 'rev' && board.token.rev === this.store.currentRev?.()) {
          this.caughtUp = true
          return false
        }
        this.setState({ syncingExternal: true })
      }
      const outcome = await this.hydrateForEditing(board)
      if (outcome.kind !== 'restored') {
        decodeFailed = true
        return false
      }
      prepared = current()
      return prepared
    }
    let loaded: LoadedBoard | null
    try {
      loaded = (await this.store.reloadExternal?.(message.boardFile || undefined, prepare, message.rev)) ?? null
    } catch (e) {
      if (untold && e instanceof VaultUnreachableError) return // asked again
      return failed()
    }
    if (decodeFailed) return failed()
    if (!loaded || (!prepared && !(await prepare(loaded))) || !current()) {
      if (decodeFailed) failed()
      else if (untold) later()
      return
    }
    this.showExternal(loaded, version)
  }

  /** Shows a newer board from the folder: the view stays where it is. `version`: `directEditsVersion` as the read began. */
  private showExternal(loaded: Pick<LoadedBoard, 'doc' | 'token' | 'agentBoard' | 'directEdits'>, version: number) {
    if (!this.autosaver.adopt(loaded.doc, loaded.token)) return
    this.caughtUp = true
    this.rememberCodes(loaded.doc)
    const notes = this.notes
    const objects = loaded.doc.objects.map(rec => notes && rec.type === 'text' ? notes.currentWords(rec) : rec)
    this.applyRecords({ ...loaded.doc, objects })
    this.arrangeLayouts()
    const recorded = this.history.push(this.snapshot())
    this.setState({
      title: loaded.doc.title,
      appearance: loaded.doc.appearance ?? {},
      agentBoard: Boolean(loaded.agentBoard),
      ...(version === this.directEditsVersion && { directEdits: Boolean(loaded.directEdits) }),
      ...(recorded && this.state.notice?.undo && { notice: null }),
    })
    this.splitNoteCards()
    notes?.opened() // Refresh membership without treating a removed card as a local note deletion.
    this.syncState()
  }

  /** Rule L8: what this tab shows, for the live link; null until the board has opened. Reads only. */
  liveView(): LiveView | null {
    if (!this.live) return null
    const view = this.viewRect()
    const visibleIds = this.liveItems()
      .filter(({ box }) => box.right >= view.left && box.left <= view.right && box.bottom >= view.top && box.top <= view.bottom)
      .map(({ id }) => id)
    return { selectedIds: this.selectedIds(), visibleIds, viewport: { ...this.getViewport() }, canvasSize: { ...this.state.canvasSize }, busy: this.isLiveBusy() || this.state.syncingExternal, ...(this.state.readOnly !== null && { readOnly: true }) }
  }

  /**
   * Rules L8 and L11 (spec rule 32): a picture of `target` (`viewport`, `selection`, a frame, or ids and
   * codes separated by commas) at `width` pixels, with each label code drawn on it when `labels`.
   * Drawn from what the canvas shows right now (including an active text edit or a drag in progress),
   * with its photos decoded away from the page: it never touches the canvas, the history or a save,
   * and a gesture in progress goes on. Rejects with the sentence that says why it cannot be drawn.
   */
  async renderLivePicture(target: string, labels: boolean, width: number): Promise<LivePicture> {
    if (!this.live) throw new Error('The board has not opened yet.')
    const found = pictureRegion(target, { items: this.liveItems(), selectedIds: this.selectedIds(), view: this.viewRect() })
    if ('error' in found) throw new Error(found.error)
    const { region } = found
    const scene = stampItemCodes(this.snapshot(), this.codes)
    const size = regionBitmapSize(region, width)
    const bytes = (id: string) => {
      const stored = this.assets.bytes(id)
      return stored && new Blob([stored.bytes], { type: stored.type })
    }
    const images = await decodeRegionImages(scene, region, size.width / Math.max(1, region.right - region.left), { getImage: (id) => this.assets.get(id), bytes })
    try {
      if (this.disposed) throw new Error('The tab is closing.')
      const dom = this.scene
      const { canvas, boxes } = await renderSceneRegionToCanvas(scene, region, {
        getImage: images.getImage,
        size,
        measurer: dom.layer.measurer,
        cardSize: (rec) => dom.builtCardBound(rec),
        ...(this.state.appearance.style?.background !== undefined && { background: this.state.appearance.style.background }),
      })
      const ctx = canvas.getContext('2d')
      if (labels && ctx) drawItemLabels(ctx, boxes, size)
      const legend = boxes.flatMap((b) => (b.code !== undefined ? [{ code: b.code, id: b.id, kind: b.kind }] : []))
      return { blob: await canvasToWebpBlob(canvas, 0.8), width: size.width, height: size.height, legend }
    } finally {
      images.close()
    }
  }

  // ---- notes (Slice 5, Step 5d: N16 to N20) ------------------------------------------------------

  private createNoteSync(api: NonNullable<BoardStore['notes']>): NoteSync {
    return new NoteSync({
      api,
      boardFile: () => this.store.boardFile?.() ?? null,
      editable: () => this.editable && !this.viewer, // a viewer reads the notes and writes none
      cards: () => this.noteCards(),
      showBlocks: (id, blocks) => {
        const obj = this.objectById(id)
        const td = obj && textDataOf(obj)
        if (obj && td) this.text.showContent(obj, contentOfBlocks(blocks, td))
        // Rules Y20, Y21: the cards after it follow, on screen and in what is saved, with no step of their own.
        if (obj && this.arranger.layoutFrameOfItem(obj)) queueMicrotask(() => this.rearrangeLaidOut())
      },
      mergeIntoEdit: (id, blocks) => {
        const obj = this.objectById(id)
        if (obj) this.text.mergeIntoEdit(obj, blocks)
      },
      mapHistory: (pick, fn) => this.mapHistoryTexts(pick, fn),
      persist: () => this.autosaver.markDirty(),
      repoint: (from, to, ids) => {
        if (this.repointCards(from, to, ids)) this.autosaver.markDirty()
        this.syncState()
      },
      endEdit: (id) => {
        if (this.text.isEditing(this.objectById(id))) this.finishEditing()
      },
      notify: (kind, message, undo) => this.notify(kind, message, { undo: undo === true }),
      changed: () => {
        this.syncState()
        this.canvas.requestRenderAll()
      },
      now: () => Date.now(),
    })
  }

  // ---- proposals (agent canvas Slice 7, Step 7c: A20 to A27, A36 to A38, T29 to T45) ----------------

  /** The proposals of this board with at least one undecided row, oldest first: the same array until something changes. */
  pendingProposals(): readonly PendingProposal[] {
    return this.pending?.proposals() ?? NO_PROPOSALS
  }

  /** One baseline for both sides of a comparison. Never commit a preview to draw it. */
  versionBoard(): BoardState {
    return this.proposalBoard().board
  }

  versionAssets() {
    return {
      getImage: (id: string) => this.assets.get(id),
      bytes: (id: string) => {
        const stored = this.assets.bytes(id)
        return stored && new Blob([stored.bytes], { type: stored.type })
      },
    }
  }

  async previewProposal(id: string, base: BoardState): Promise<ProposalVersion | null> {
    const pending = this.pending
    if (!pending) return null
    await pending.settled(id)
    if (this.disposed || !this.pendingProposals().some(p => p.proposal.id === id)) return null
    const ids: string[] = []
    const plan = pending.planAccept(id, undefined, base, () => {
      const key = newId()
      ids.push(key)
      return key
    })
    return { id, base, ids, plan }
  }

  /** T30: what the live link's `onProposals` is handed; asks again when `boardFile` is this board's. */
  proposalsChanged(boardFile: string) {
    this.pending?.changedFor(boardFile)
  }

  /** A22, T33, T34: a decision can be made: the board has loaded, can be edited, and no gesture or crop is open. */
  private canDecide(): boolean {
    if (this.viewer) return this.live && !boardLocked(this.state) && this.deciding === null
    return this.editable && !this.busy && this.crop === null
  }

  /**
   * T33: accepts the rows `rows` of the proposal `id` (all still undecided when none are named) as one undo step.
   * A text edit is finished first; the rows still pending are applied by the model in one `commit`, words on a
   * note card are saved as an edit of them by hand is (A23), the selection stays as it was less what a delete
   * removed, and the outcomes are told to Yuriful. Resolves once the board is changed, not when Yuriful answers.
   */
  async acceptProposal(id: string, rows?: readonly number[], shown?: ProposalVersion): Promise<Decided> {
    const pending = this.pending
    if (this.viewer) {
      const known = await this.beforeAccepting(id)
      if (known) return known
    }
    if (!pending || !this.canDecide()) return NOTHING_DECIDED
    await pending.settled(id) // T39, T42: the pictures and notes it needs
    if (this.disposed || !this.canDecide()) return NOTHING_DECIDED
    const gone = this.viewer ? null : await pending.goneBeforeAccept(id, rows)
    if (this.disposed || !this.canDecide()) return NOTHING_DECIDED
    if (gone) {
      const why = gone === 'superseded' ? SUPERSEDED : ALREADY_DECIDED
      this.notify('info', why)
      return refused(why)
    }
    this.finishEditing()
    if (!this.canDecide()) return NOTHING_DECIDED
    const base = this.versionBoard()
    // Remote notes, renames and decisions can arrive while Versions is open.
    // Re-resolve after all awaits and refuse a different board or set of changes.
    if (shown && (shown.id !== id || shown.base !== base)) return NOTHING_DECIDED
    let next = 0
    const plan = pending.planAccept(id, rows, base, shown ? () => shown.ids[next++] ?? newId() : newId)
    if (shown && JSON.stringify(plan) !== JSON.stringify(shown.plan)) return NOTHING_DECIDED
    const result = plan.result
    if (!result && this.viewer && plan.notApplied.length === 0) return refused(ALREADY_DECIDED)
    if (!result) return { applied: [], notApplied: plan.notApplied }
    const blocked = this.viewer && noteOnComputer(base, result.board)
    if (blocked) return { applied: [], notApplied: result.applied.map((n) => ({ n, why: blocked })) }
    const { frames, objects, wires } = result.board
    const scene = this.history.current
    if (this.viewer) this.deciding = 'applying'
    this.applyRecords({ frames, objects, ...(wires && { wires }) })
    this.deleting = plan.deleting // A24: a note whose last card goes is binned with the Undo line (T7)
    try {
      this.commit()
    } finally {
      this.deleting = false
      if (this.viewer) this.deciding = 'saving'
    }
    const made = new Map(result.made.map((m) => [m.n, m.id]))
    const outcomes = result.applied.map((n) => ({ n, state: 'accepted' as const, ...(made.has(n) && { made: made.get(n)! }) }))
    if (this.viewer) {
      // D3 of the phone view: the folder takes the board and the decision together, or neither.
      const why = await this.saveAccepted(this.viewer, id, outcomes, scene, base, result.board)
      if (why !== null) return { applied: [], notApplied: outcomes.map(({ n }) => ({ n, why })) }
      pending.taken(id, outcomes)
    } else {
      const acceptId = this.nextAcceptId++
      const baseAssets = referencedAssetIds(base.objects)
      const unbackedVideoAssets = [...new Set(
        result.board.objects.flatMap((o) =>
          o.type === 'video' && !baseAssets.has(o.assetId) && !(this.assets.bytes(o.assetId)?.bytes.byteLength) ? [o.assetId] : [],
        ),
      )]
      this.acceptSteps.set(acceptId, { proposalId: id, before: scene, after: this.history.current, unbackedVideoAssets })
      if (this.acceptSteps.size > 20) this.acceptSteps.delete(this.acceptSteps.keys().next().value!)
      pending.decided(id, outcomes, acceptId)
    }
    return { applied: result.applied, notApplied: plan.notApplied }
  }

  /** Monotonic key per local Accept batch so a delayed refusal never undoes another row's Accept. */
  private nextAcceptId = 1
  /** The board before and after each local Accept batch, to take it back if Yuriful never records it. */
  private readonly acceptSteps = new Map<number, { proposalId: string; before: Scene; after: Scene; unbackedVideoAssets: readonly string[] }>()
  private readonly refusedAccepts: Array<{ acceptId?: number; id: string; why: 'superseded' | 'decided' }> = []

  /**
   * Takes back an Accept that Yuriful refused for good, once nothing is in the middle of happening. The step is
   * undone only while it is the last thing done to the board. After any later edit the board stays as it is
   * (except scrubbing any URL-only video assets introduced by the refused Accept — originals, duplicates, and
   * history entries — so later edits stay savable and Undo cannot restore a deleted video), and the person is
   * told what is on it.
   */
  private settleRefusedAccepts() {
    while (this.refusedAccepts.length > 0 && this.canDecide() && this.text.editedTarget() === null) {
      const { acceptId, id, why } = this.refusedAccepts.shift()!
      const key = acceptId ?? [...this.acceptSteps.entries()].find(([, s]) => s.proposalId === id)?.[0]
      const step = key !== undefined ? this.acceptSteps.get(key) : undefined
      if (key !== undefined) this.acceptSteps.delete(key)
      if (!step) continue
      const stillUnbacked = new Set(step.unbackedVideoAssets.filter((aid) => !(this.assets.bytes(aid)?.bytes.byteLength)))
      const scrubHistory = () => {
        if (stillUnbacked.size === 0) return false
        let scrubbed = false
        this.history.map((s) => {
          const next = scrubUnbackedVideos(s, stillUnbacked)
          if (next !== s) scrubbed = true
          return next
        })
        return scrubbed
      }
      if (this.history.current === step.before) {
        scrubHistory()
        continue
      }
      const lead = why === 'superseded' ? 'This proposal was combined into another one' : 'This proposal was decided on another device'
      if (this.history.current !== step.after) {
        const beforeScrub = this.history.current
        if (scrubHistory()) {
          if (!sceneEqual(beforeScrub, this.history.current)) {
            const cur = this.history.current
            this.applyRecords({ frames: cur.frames, objects: cur.objects, ...(cur.wires && cur.wires.length > 0 && { wires: cur.wires }) })
            this.autosaver.markDirty()
            this.syncState()
          }
          this.notify('info', `${lead}. Its video was removed so your other edits can save.`)
          continue
        }
        this.notify('info', `${lead}. What you accepted is still on the board.`)
        continue
      }
      this.undo()
      this.history.forgetRedo()
      scrubHistory()
      this.syncState()
      this.notify('info', `${lead}, so your Accept was undone.`)
    }
  }

  /** T34: rejects the rows `rows` of the proposal `id` (all still undecided when none are named). Changes nothing on the board and leaves a text edit open. */
  async rejectProposal(id: string, rows?: readonly number[]): Promise<Decided> {
    const pending = this.pending
    if (!pending || !this.canDecide()) return NOTHING_DECIDED
    const plan = pending.planReject(id, rows)
    pending.decided(id, plan.applied.map((n) => ({ n, state: 'rejected' as const })))
    return plan
  }

  // ---- viewer mode ("Phone view" in docs/expected-behavior.md) ---------------------------------------

  /** While a proposal is accepted in viewer mode: being put on the board, then waiting for the folder. Always null in the editor. */
  private deciding: 'applying' | 'saving' | null = null
  /** The one proposal whose marks are drawn in viewer mode. */
  private decision: string | null = null
  /** The last look at the folder ended with its newest board on screen. */
  private caughtUp = false
  /** A proposal whose Accept was never answered: the folder may have it. */
  private unanswered: string | null = null
  /** The next look at the folder reads the whole board, since what the store knows of it may be behind. */
  private rereading = false
  private phoneDoc: { board: BoardState; doc: BoardDoc } | null = null

  /** The board as the phone view reads it. Moving its view is never saved. */
  readonly phone = createPhoneBoard({
    view: () => this.getViewport(),
    setView: (view) => this.setViewport(view, false),
    size: () => this.state.canvasSize,
    drawn: () =>
      this.canvas.getObjects().flatMap((obj) => {
        const id = idOf(obj)
        const picture = captionOf(obj)
        return id === undefined || this.text.isBlank(obj) ? [] : [{ id, frame: isFrame(obj), corners: sceneCorners(obj), ...(picture !== undefined && { captionOf: picture }) }]
      }),
    frames: () => this.state.frameDestinations,
    doc: () => {
      const board = this.versionBoard()
      if (this.phoneDoc?.board !== board) this.phoneDoc = { board, doc: { version: DOC_VERSION, ...board, viewport: DEFAULT_VIEWPORT } }
      return this.phoneDoc.doc
    },
    assetFile: (assetId) => {
      const asset = this.assets.bytes(assetId)
      return asset ? imageFileName(asset) : null
    },
  })

  /** Draws the marks of this proposal alone, or none. */
  showDecision(id: string | null) {
    if (this.decision === id) return
    this.decision = id
    this.renderPending()
  }

  /** The box, in scene units, round everything the open rows of a proposal would change; null when none of it shows. */
  decisionBox(id: string): Rect | null {
    const p = this.pendingProposals().find((x) => x.proposal.id === id)
    if (!p) return null
    const scene = { boxOf: this.pendingBoxOf(), vpt: this.canvas.viewportTransform }
    const frames = framesAfter(p)
    const corners = p.rows.flatMap((row) => {
      const item = p.proposal.items.find((i) => i.n === row.n)
      const box = item && rowBox(item, row, scene, frames)
      return box ? [{ x: box.left, y: box.top }, { x: box.right, y: box.bottom }] : []
    })
    return corners.length === 0 ? null : boxOf(corners)
  }

  /** D4: why accepting it is left to the computer, or null: worked out from the board it would give. */
  acceptBlocked(id: string): string | null {
    const before = this.versionBoard()
    const after = this.pending?.planAccept(id, undefined, before, newId).result
    return after ? noteOnComputer(before, after.board) : null
  }

  /** Rejections made here that Yuriful has not taken yet; they are sent again whenever its proposals are asked for. */
  decisionsUnsent(): boolean {
    return this.pending?.unsent() ?? false
  }

  /**
   * Viewer mode: looks at the folder and shows its newest board, for what no message told of. True when that
   * board is on screen now; false leaves the one there was, to be tried again.
   */
  async catchUp(): Promise<boolean> {
    if (!this.viewer || !this.live) return false
    while (this.externalSync) await this.externalSync
    if (this.deciding) return false
    this.caughtUp = false
    if (this.rereading) return this.readWhole()
    this.pendingExternal = UNTOLD
    await (this.externalSync = this.syncExternalBoards())
    return this.caughtUp
  }

  /** Reads the board's note files again, for what changed while nothing was heard: the phone slept, or the live link was broken. False when one could not be read. */
  async rereadNotes(): Promise<boolean> {
    if (!this.notes) return true
    const known = await this.notes.reread()
    if (!this.disposed) for (const { noteFile } of this.noteCards()) this.pending?.noteChanged(noteFile)
    return known
  }

  /** Opens the board again in place, with what waits on it: after a save whose answer never came, or one refused for a board not on screen. */
  private async readWhole(): Promise<boolean> {
    const version = this.directEditsVersion
    const outcome = await this.hydrateForEditing()
    if (this.disposed || outcome.kind !== 'restored') return false
    this.rereading = false
    this.showExternal({ ...outcome, agentBoard: this.state.agentBoard, directEdits: this.state.directEdits }, version)
    await this.pending?.ask()
    return this.caughtUp
  }

  /** What is known before an Accept in viewer mode begins; null to go on with it. */
  private async beforeAccepting(id: string): Promise<Decided | null> {
    if (this.rereading && !(await this.catchUp())) return refused(NOT_REACHED)
    while (this.externalSync) await this.externalSync
    if (this.unanswered !== id || this.pendingProposals().some((p) => p.proposal.id === id)) return null
    // Its Accept was never answered, and it no longer waits: the folder says what became of it.
    const file = this.store.boardFile?.()
    const listed = file ? await this.store.proposals?.list(file, 'all').catch(() => null) : null
    const items = listed?.ok ? listed.proposals.find((p) => p.id === id)?.items : undefined
    if (!items) return refused(NOT_REACHED)
    const applied = items.flatMap((i) => (i.outcome?.state === 'accepted' ? [i.n] : []))
    return applied.length > 0 ? { applied, notApplied: [] } : null
  }

  /**
   * D3: saves the board an accepted proposal just made and the decision with it, and resolves to null only once
   * the folder has both. Otherwise the board goes back to `scene`, as it was, and the sentence says why.
   */
  private async saveAccepted(viewer: ViewerSaver, id: string, outcomes: ProposalOutcomeEntry[], scene: Scene, before: BoardState, after: BoardState): Promise<string | null> {
    this.unanswered = null
    const saved = await viewer.saveDecision((stored, shown) => onlyDecided(stored, before, after, shown), { proposal: id, outcomes })
    this.deciding = null
    if (this.disposed) return NOT_REACHED
    if (saved.kind === 'saved') {
      this.setState({ save: saved }) // also lets in a live change that waited for this
      return null
    }
    this.applyRecords(scene)
    this.history.reset(scene)
    this.syncState()
    const decided = saved.kind === 'error' && (saved.message === ALREADY_DECIDED || saved.message === SUPERSEDED)
    if (decided || saved.kind === 'unavailable') {
      // The store can't read past an earlier save whose answer was lost. Reading the whole board can.
      if (!(await this.catchUp())) {
        this.rereading = true
        await this.catchUp()
      }
      if (decided) await this.pending?.ask()
      return decided ? saved.message : CHANGED_MEANWHILE
    }
    if (saved.kind === 'error' && !saved.unreachable) return saved.message
    this.unanswered = id
    this.rereading = true
    return NOT_REACHED
  }

  /** T38: whether the layer is shown. */
  pendingShown(): boolean {
    return this.pendingOn
  }

  /** T38: hides or shows the layer's marks; nothing else changes. */
  setPendingShown(shown: boolean) {
    if (this.pendingOn === shown) return
    this.pendingOn = shown
    this.renderPending()
    for (const l of this.listeners) l()
    if (this.deferredExternal && !this.externalSync && !this.isLiveBusy()) {
      queueMicrotask(() => this.flushDeferredExternal())
    }
  }

  /**
   * T57: brings what row `n` of the proposal `id` would change into view and highlights its mark, selecting
   * nothing. The box is the one the layer puts the row's mark on (`rowBox`): when it is wholly inside the part
   * of the canvas a person can see nothing moves, otherwise the view goes where a board opened at an item's
   * address puts it (`revealViewport`), a move of the view remembered as a pan is. A row with no mark (T38)
   * moves nothing and leaves no mark highlighted. Writes no history and saves nothing.
   */
  revealPendingRow(id: string, n: number) {
    if (!this.pendingLayer || !this.live) return
    const p = this.pendingProposals().find((x) => x.proposal.id === id)
    const row = p?.rows.find((r) => r.n === n)
    const item = p?.proposal.items.find((i) => i.n === n)
    const box = p && row && item ? rowBox(item, row, { boxOf: this.pendingBoxOf(), vpt: this.canvas.viewportTransform }, framesAfter(p)) : null
    this.pendingLayer.highlight(box ? { id, n } : null)
    if (box) this.revealBox(box)
    this.renderPending()
  }

  /** T57: no mark highlighted (the proposals panel closed). */
  clearPendingHighlight() {
    if (!this.pendingLayer) return
    this.pendingLayer.highlight(null)
    this.renderPending()
  }

  /** Each item's upright box on the canvas now, in scene units, as the proposals layer reads it. */
  private pendingBoxOf(): (id: string) => Rect | null {
    const byId = new Map<string, FabricObject>()
    for (const obj of this.canvas.getObjects()) if (!this.text.isBlank(obj)) byId.set(idOf(obj) ?? '', obj)
    return (id) => {
      const obj = byId.get(id)
      return obj ? boxOf(sceneCorners(obj)) : null
    }
  }

  /**
   * The board as the tab has it, with label codes, each text's drawn height (T19, T31) and each image's
   * original size as the canvas draws it (as a save stores them, rules Z1 to Z7), worked out again when it changes.
   */
  private proposalBoardCache: { scene: Scene; codes: number; title: string; sizes: string; board: BoardState } | null = null
  private proposalBoard(): { key: unknown; board: BoardState } {
    const scene = this.history.current
    const sources = new Map<string, Size>()
    for (const o of scene.objects) {
      const obj = isMediaRecord(o) ? this.objectById(o.id) : undefined
      if (obj) sources.set(o.id, imageSizeOf(obj))
    }
    const sizes = [...sources].map(([id, s]) => `${id}:${s.width}x${s.height}`).join(',')
    const c = this.proposalBoardCache
    if (c && c.scene === scene && c.codes === this.codes.size && c.title === this.state.title && c.sizes === sizes) return { key: c, board: c.board }
    const stamped = stampItemCodes({ frames: scene.frames, objects: scene.objects }, this.codes)
    const objects = stamped.objects.map((o) => {
      if (isMediaRecord(o)) {
        const s = sources.get(o.id)
        return s && s.width > 0 && s.height > 0 ? { ...o, sourceWidth: s.width, sourceHeight: s.height } : o
      }
      if (o.type !== 'text' || o.height !== undefined) return o
      const h = this.scene.drawnHeightOf(o) ?? this.scene.measureRecord(o).height
      return Number.isFinite(h) && h > 0 ? { ...o, drawnHeight: h } : o
    })
    const board: BoardState = { title: this.state.title, frames: stamped.frames, objects, ...(scene.wires && { wires: scene.wires }) }
    const next = { scene, codes: this.codes.size, title: this.state.title, sizes, board }
    this.proposalBoardCache = next
    return { key: next, board }
  }

  private createPending(api: NonNullable<BoardStore['proposals']>): PendingProposals {
    return new PendingProposals({
      api,
      fonts: this.importedFonts,
      notes: this.store.notes ?? null,
      boardFile: () => this.store.boardFile?.() ?? null,
      ready: () => this.live,
      // T32: a gesture unsettled, a text being edited or a crop open; panning and zooming are not such a moment.
      quiet: () => this.gesture === null && this.crop === null && this.text.editedTarget() === null && this.deciding === null,
      board: () => this.proposalBoard(),
      sizer: {
        textHeight: (rec) => this.scene.measureRecord(rec).height,
        looseWidth: (rec) => this.scene.measureRecord(rec).width,
      },
      noteWords: (file) => {
        if (!this.notes) return undefined
        if (this.notes.badge(file) === 'missing') return null
        return this.notes.content(file) ?? undefined
      },
      imageFiles: () => {
        const files = new Map<string, string | null>()
        for (const o of this.history.current.objects) if (isMediaRecord(o)) files.set(o.assetId, this.assets.bytes(o.assetId)?.name ?? null)
        return files
      },
      hasImage: (id) => this.assets.get(id) !== undefined,
      takeImage: (asset) => this.assets.load(asset),
      hasVideo: (id) => this.assets.videoUrl(id) !== undefined,
      takeVideo: (asset) => this.assets.loadVideo(asset),
      hasKeyframe: (id) => this.storedKeyframes.has(id),
      takeKeyframe: (asset) => {
        if (!this.assets.get(asset.id)) this.storedKeyframes.set(asset.id, asset)
      },
      acceptRefused: (id, why, acceptId) => {
        this.refusedAccepts.push({ acceptId, id, why })
        this.settleRefusedAccepts()
      },
      changed: () => {
        this.renderPending()
        for (const l of this.listeners) l()
      },
      redraw: () => this.renderPending(),
    })
  }

  /** A36, T38: draws the layer from what is shown, at the canvas's viewport. */
  private renderPending() {
    if (!this.pendingLayer || this.disposed) return
    const on = this.pendingOn && this.live
    this.pendingLayer.render(on, {
      proposals: this.viewer ? this.pendingProposals().filter((p) => p.proposal.id === this.decision) : this.pendingProposals(),
      boxOf: on ? this.pendingBoxOf() : () => null,
      imageSrc: (assetId) => this.assets.get(assetId)?.src || null,
      vpt: this.canvas.viewportTransform,
    })
  }

  private objectById(id: string): FabricObject | undefined {
    return this.canvas.getObjects().find((o) => idOf(o) === id)
  }

  /** Every note card on the canvas, the one being typed into included (even blank). */
  private noteCards(): NoteCard[] {
    const out: NoteCard[] = []
    for (const obj of this.canvas.getObjects()) {
      const td = this.text.isText(obj) ? textDataOf(obj) : undefined
      const id = idOf(obj)
      if (!td || td.noteFile === undefined || id === undefined) continue
      out.push({ id, noteFile: td.noteFile, ...(td.font && { font: td.font }), blocks: blocksOfText(td), editing: this.text.isEditing(obj) })
    }
    return out
  }

  /**
   * A change made outside the history that every kept scene must take (a note's words changed outside,
   * a note renamed): every history step, and the scene an open gesture or crop was begun from, which
   * saves store while it is open and cancelling puts back. Cancelling then undoes the gesture alone:
   * places and sizes go back, a note card's words and name stay its file's (N1).
   */
  private mapHistoryTexts(pick: (rec: TextRecord) => boolean, fn: (rec: TextRecord) => TextRecord) {
    const map = (scene: Scene): Scene => {
      let changed = false
      const objects = scene.objects.map((o) => {
        if (o.type !== 'text' || !pick(o)) return o
        const next = fn(o)
        if (next !== o) changed = true
        return next
      })
      return changed ? { ...scene, objects } : scene
    }
    this.history.map(map)
    if (this.gesture) this.gesture.base = map(this.gesture.base)
    if (this.crop) this.crop.base = map(this.crop.base)
  }

  /** T9: the cards naming `from` (only `ids` when given) name `to`, in every history step too. True when any card on the canvas changed. */
  private repointCards(from: string, to: string, ids?: readonly string[]): boolean {
    const key = foldCase(from)
    const names = (file: string | undefined, id: string | undefined) => file !== undefined && foldCase(file) === key && (!ids || (id !== undefined && ids.includes(id)))
    let changed = false
    for (const obj of this.canvas.getObjects()) {
      const td = this.text.isText(obj) ? textDataOf(obj) : undefined
      if (!td || !names(td.noteFile, idOf(obj))) continue
      setTextData(obj, { ...td, noteFile: to })
      changed = true
    }
    this.mapHistoryTexts((rec) => names(rec.noteFile, rec.id), (rec) => ({ ...rec, noteFile: to }))
    return changed
  }

  /** The one selected text that is a note card, with its file. */
  private selectedNoteCard(): { obj: FabricObject; path: string } | null {
    const objs = this.canvas.getActiveObjects()
    const obj = objs.length === 1 ? objs[0] : undefined
    const path = obj && this.text.isText(obj) ? textDataOf(obj)?.noteFile : undefined
    return obj && path !== undefined ? { obj, path } : null
  }

  /** The one selected text Create Markdown note applies to (N16). */
  private turnTarget(): FabricObject | null {
    const objs = this.canvas.getActiveObjects()
    const obj = objs.length === 1 ? objs[0] : undefined
    if (!obj || !this.text.isText(obj) || isLocked(obj) || captionOf(obj) !== undefined || this.text.isBlank(obj)) return null
    return textDataOf(obj)?.noteFile === undefined ? obj : null
  }

  private noteSelection(single: FabricObject | undefined, locked: boolean): NoteSelectionInfo | null {
    if (!this.notes || !single || !this.text.isText(single)) return null
    const td = textDataOf(single)
    if (!td) return null
    const canChange = this.editable && !locked
    if (td.noteFile === undefined) return { path: null, missing: false, pending: false, outside: null, canTurnInto: canChange && this.turnTarget() === single, canChange, diffOpen: false }
    const id = idOf(single) ?? ''
    const info = this.notes.info({ id, noteFile: td.noteFile })
    // The before/after view stays open only on the card it was opened on, while its change is there.
    if (this.noteDiffFor !== null && (this.noteDiffFor !== id || !info.outside)) this.noteDiffFor = null
    // N5: until its file is first read, the panel treats the card as a waiting copy (`noteCardOf` still counts it).
    return { path: info.path, missing: info.missing, pending: info.pending || info.reading, outside: info.outside, canTurnInto: false, canChange, diffOpen: this.noteDiffFor === id }
  }

  /** The card whose before/after view is open (rule 67), or null. */
  private noteDiffFor: string | null = null

  /** Opens or closes the selected note card's before/after view (rule 67). */
  setNoteDiffOpen(open: boolean) {
    const card = this.selectedNoteCard()
    this.noteDiffFor = open && card ? (idOf(card.obj) ?? null) : null
    this.syncState()
  }

  /** N20: a badge pressed on the canvas selects its card; a "changed outside" one also opens its before/after view, in one click. */
  private pickNoteBadge(id: string, kind: 'missing' | 'outside') {
    this.selectLayer(id)
    const card = this.selectedNoteCard()
    if (kind === 'outside' && card && idOf(card.obj) === id) this.setNoteDiffOpen(true)
  }

  private renderNoteBadges() {
    const notes = this.viewer ? null : this.notes // each is a button that starts an edit
    const items = notes && this.live
      ? this.canvas.getObjects().flatMap((obj) => {
          const td = this.text.isText(obj) ? textDataOf(obj) : undefined
          const id = idOf(obj)
          const badge = td?.noteFile !== undefined ? notes.badge(td.noteFile) : null
          if (!badge || id === undefined || obj.visible === false || this.text.isEditing(obj)) return []
          const at = badge === 'outside' ? notes.info({ id, noteFile: td!.noteFile! }).outside?.at : undefined
          return [{ id, kind: badge, text: badge === 'missing' ? 'Missing note' : `Changed outside · ${noteTime(at ?? Date.now())}`, corners: sceneCorners(obj) }]
        })
      : []
    this.noteBadges.render(items, this.canvas.viewportTransform, this.state.canvasSize)
  }

  /**
   * N4: the card of the board that shows the note `path` (compared as file names are), leaving out `except`
   * and a copy still waiting for a file of its own (S9), which is not the note's card.
   */
  private noteCardOf(path: string, except?: FabricObject): FabricObject | undefined {
    const key = foldCase(path)
    return this.canvas.getObjects().find((obj) => {
      const td = obj !== except && this.text.isText(obj) ? textDataOf(obj) : undefined
      return td?.noteFile !== undefined && foldCase(td.noteFile) === key && !this.notes?.info({ id: idOf(obj) ?? '', noteFile: td.noteFile }).pending
    })
  }

  /**
   * N4.2, N4.3: a card of the board shows the note `path`; `besidesSelected` leaves out the selected card (the
   * one Choose file… points at another note).
   */
  noteOnBoard(path: string, besidesSelected = false): boolean {
    return this.noteCardOf(path, besidesSelected ? this.selectedNoteCard()?.obj : undefined) !== undefined
  }

  /**
   * N4.2: selects the card of the note `path`, as a click on its row in the layer list does, and brings it into
   * view when it is not wholly in view (`revealBox`). Records nothing and saves nothing. False when the board
   * shows no card of it.
   */
  private async showNoteCard(path: string): Promise<boolean> {
    const obj = this.noteCardOf(path)
    const id = obj && idOf(obj)
    if (!obj || id === undefined) return false
    this.selectLayer(id)
    // The inspector the selection brings narrows the part a person can see: wait until it is drawn.
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
    if (this.disposed || !this.canvas.getObjects().includes(obj)) return true
    this.scene.syncAllCards({ keepWidth: true }) // text proxies are their cards' current size; changes no record
    this.revealBox(this.boxOfItem(obj))
    return true
  }

  /**
   * N4.6: a board that shows a note on several cards (one from before rule N4, or written by hand) keeps the
   * note on the first of them in stored order; each of the others gets a file of its own holding the words
   * it shows, named as a duplicate's is (T6), with no undo step, and the board is then saved. The one place
   * this is done: as a board opens, which is the only way a board comes in. Nothing is done on a board that
   * cannot be changed, and a board with one card per note writes nothing.
   */
  private splitNoteCards() {
    if (!this.notes || !this.editable) return
    const extra = extraNoteCards(this.history.current.objects).map((rec) => rec.id)
    if (extra.length > 0) void this.notes.fork(extra)
  }

  /** Runs a Duplicate or a paste; each note card it adds gets a file of its own (T6). */
  private copyingNotes(add: () => boolean) {
    const before = new Set(this.canvas.getObjects().map((o) => idOf(o)))
    if (!add() || !this.notes) return
    const ids = this.noteCards().filter((c) => !before.has(c.id)).map((c) => c.id)
    if (ids.length > 0) void this.notes.fork(ids)
  }

  /** The live link heard of a note (N14, T9). */
  noteEvent(message: LiveNoteMessage) {
    if (message.type === 'links-renamed') {
      void this.followRename(message.changes, message.updatedBoards, this.store.isBoard?.(message.source) ?? false)
      return
    }
    const heard = this.notes?.heard(message)
    if (message.type === 'note-changed' || message.type === 'note-deleted') this.pending?.noteChanged(message.path)
    else if (message.type === 'note-renamed') {
      this.pending?.noteChanged(message.from)
      this.pending?.noteChanged(message.to)
    }
    if (heard?.renamed) void this.followNoteRename(heard.renamed.from, heard.renamed.to, heard.renamed.updatedBoards)
  }

  /**
   * T9: the note `from` is now `to`, and the server has rewritten the board files `updatedBoards`.
   * The cards follow; when this board's file was one of them, its new revision is taken as this tab's
   * own, so the next save is no conflict. A board whose file was not rewritten saves the new name.
   */
  private async followNoteRename(from: string, to: string, updatedBoards: readonly string[]) {
    if (!this.notes || this.disposed) return
    this.notes.renamed(from, to)
    const repointed = this.repointCards(from, to)
    await this.followRename([noteRename(from, to)], updatedBoards, false, { from, to, repointed })
  }

  /** X2. A frame rename is one undo step for its own board, including plain cards on it.
   * Note files and references on other boards follow the saved name outside that board's undo. */
  private changeLinkWords(changes: readonly WikiRename[], scope: 'local' | 'source' | 'foreign'): boolean {
    const takes = (rec: TextRecord) => rec.text.includes('[[') && (scope === 'foreign' || !!rec.noteFile === (scope === 'source'))
    let changed = false
    for (const obj of this.canvas.getObjects()) {
      if (!this.text.isText(obj)) continue
      const rec = toRecord(obj)
      if (rec?.type !== 'text' || !takes(rec)) continue
      const next = followWikiCard(rec, changes)
      if (next === rec) continue
      const blocks = blocksOfText(next)
      if (this.text.isEditing(obj)) this.text.mergeIntoEdit(obj, blocks)
      else this.text.showContent(obj, contentOfBlocks(blocks, next))
      changed = true
    }
    if (scope !== 'local') this.mapHistoryTexts(takes, rec => followWikiCard(rec, changes))
    return changed
  }

  private async followRename(changes: readonly WikiRename[], updatedBoards: readonly string[], source: boolean, note?: { from: string; to: string; repointed: boolean }) {
    if (this.disposed) return
    this.notes?.linksRenamed(changes)
    const words = this.changeLinkWords(changes, source ? 'source' : 'foreign')
    if (words && !this.busy && !this.crop && this.rearrangeLaidOut()) this.autosaver.markDirty()
    if (words || note?.repointed) this.syncState()
    const file = this.store.boardFile?.()
    if (!file || !updatedBoards.includes(file)) {
      if (words || note?.repointed) this.autosaver.markDirty()
      return
    }
    // Adopt the revision even if an unsaved edit had just removed the last reference.
    await this.autosaver.follow(() => note
      ? this.store.followNoteRename?.(note.from, note.to, updatedBoards)
      : this.store.followLinkRename?.(changes, updatedBoards), board => followWikiLinks(board, changes))
  }

  /** N16, T1: the name Create Markdown note offers: the text's first line made safe, with " 2" when `notes/` has it. */
  async suggestNoteName(): Promise<string> {
    const obj = this.turnTarget()
    const td = obj ? textDataOf(obj) : undefined
    if (!td || !this.notes) return 'Note'
    let taken = new Set<string>()
    try {
      const list = await this.store.notes!.list()
      taken = new Set(list.notes.filter((n) => !n.path.includes('/')).map((n) => n.path))
    } catch {
      /* offered without the check; the server still refuses a taken name */
    }
    return suggestNoteName(td.text, taken)
  }

  /**
   * N16, T1, T4, T8: the selected text becomes a note card of a new file `notes/<name>.md`, holding its
   * words as Markdown (links to frames become plain words), in one undo step. Undo puts the text back
   * as it was and the file in the bin; Redo brings both back. Gives the sentence to show when the file
   * could not be made (the name taken, say), or null.
   */
  async turnIntoNote(rawName: string): Promise<string | null> {
    const notes = this.notes
    const obj = this.turnTarget()
    if (!notes || !obj || !this.editable || this.busy) return null
    const typed = rawName.trim().replace(/\.md$/i, '')
    const refused = noteNameRefusal(typed)
    if (refused) return refused
    const stem = sanitizeNoteName(typed)
    this.finishEditing()
    const td = textDataOf(obj)
    if (!td) return null
    const content = markdownOfBlocks(blocksOfText(td), td.font)
    let answer
    try {
      answer = await this.store.notes!.create(stem, content, false)
    } catch {
      return 'Yuriful can’t be reached.'
    }
    if (!answer.ok) return noteRefusalSentence(answer, stem)
    const now = textDataOf(obj)
    if (this.disposed || !this.editable || !now || now.noteFile !== undefined || !this.canvas.getObjects().includes(obj)) {
      void this.store.notes!.remove(answer.path).catch(() => {})
      return null
    }
    this.finishEditing()
    notes.adopt(answer.path, content, answer.revision, { owned: true })
    setTextData(obj, { ...now, noteFile: answer.path })
    this.text.showContent(obj, contentOfBlocks(noteDocToBlocks(readNoteMarkdown(content), now.font), now))
    this.commit()
    return null
  }

  /** N17, T5, T10: the notes in `notes/` and the recently deleted ones. */
  listNotes(): Promise<NoteListAnswer> {
    return this.store.notes ? this.store.notes.list() : Promise.resolve({ ok: true, notes: [], deleted: [] })
  }

  /**
   * N17, T5: a card of the note `path` in the middle of the view (staggered off one already there), selected, as
   * one undo step. Gives a sentence when it could not be read. N4.2: a note the board already shows is not
   * placed again: its card is selected and brought into view instead, adding nothing and saving nothing.
   */
  async placeNote(path: string, beside?: string): Promise<string | null> {
    const notes = this.notes
    if (!notes || !this.editable) return null
    if (await this.showNoteCard(path)) return null
    let answer
    try {
      answer = await this.store.notes!.read(path)
    } catch {
      return 'Yuriful can’t be reached.'
    }
    if (!answer.ok) return noteRefusalSentence(answer, noteStem(noteBaseName(path)))
    if (!this.editable || this.busy) return null
    if (await this.showNoteCard(answer.path)) return null // placed meanwhile (an accepted proposal)
    this.finishEditing()
    const fontSize = this.newTextFontSize()
    const surface = newTextSurface()
    const pad = paperPad({ fontSize, surface })
    const base: TextRecord = { id: newId(), type: 'text', text: '', fontSize, width: roundPositive(fontSize * 16 + 2 * pad.x), angle: 0, left: 0, top: 0, noteFile: answer.path, ...(surface && { surface }) }
    // An empty file is placed too: its card is where the note's words will go.
    const rec = withBlocks(base, noteDocToBlocks(readNoteMarkdown(answer.content)))
    notes.adopt(answer.path, answer.content, answer.revision, { owned: beside !== undefined })
    const source = beside ? this.objectById(beside) : undefined
    const box = source && this.boxOfItem(source)
    const at = box ? { x: box.right + 24 + rec.width / 2, y: box.top + this.scene.measureRecord(rec).height / 2 } : this.viewCenterScene()
    const added = this.addCopies({ scene: { frames: [], objects: [rec] }, selected: new Set([rec.id]) }, { at })
    if (!added) return 'Could not put the note on the board. Find it under Insert existing note.'
    const placed = beside ? this.noteCardOf(answer.path) : null
    if (placed) this.revealBox(this.boxOfItem(placed))
    return null
  }

  /** X4. Follow a missing note once. Never overwrite a file that arrived while the link was open. */
  async createLinkedNote(name: string, sourceId: string): Promise<string | null> {
    if (!this.notes || !this.editable || this.busy || !this.objectById(sourceId)) return 'Finish editing the board before adding a note.'
    const refused = noteNameRefusal(noteBaseName(name))
    if (refused) return refused
    try {
      const answer = await this.store.notes!.create(name, '', false)
      if (!answer.ok) return noteRefusalSentence(answer, name)
      return await this.placeNote(answer.path, sourceId)
    } catch {
      return 'Could not reach Yuriful.'
    }
  }

  /**
   * Rule 69: the selected missing note card shows the note `path` and can be edited again, as one undo step.
   * N4.3: not a note another card of the board shows (Choose file… does not offer one).
   */
  async relinkNote(path: string): Promise<string | null> {
    const notes = this.notes
    const card = this.selectedNoteCard()
    if (!notes || !card || !this.editable || this.noteCardOf(path, card.obj)) return null
    let answer
    try {
      answer = await this.store.notes!.read(path)
    } catch {
      return 'Yuriful can’t be reached.'
    }
    if (!answer.ok) return noteRefusalSentence(answer, noteStem(noteBaseName(path)))
    const td = textDataOf(card.obj)
    if (!td || !this.editable || this.busy || !this.canvas.getObjects().includes(card.obj) || this.noteCardOf(answer.path, card.obj)) return null
    notes.adopt(answer.path, answer.content, answer.revision)
    setTextData(card.obj, { ...td, noteFile: answer.path })
    this.text.showContent(card.obj, contentOfBlocks(noteDocToBlocks(readNoteMarkdown(answer.content), td.font), td))
    this.commit()
    return null
  }

  /**
   * N19, T9: the selected card's note renamed to `rawName` (made safe, in the same folder), with every
   * card of it on every board following. Gives the sentence to show when it is refused, or null.
   */
  async renameNote(rawName: string): Promise<string | null> {
    const notes = this.notes
    const card = this.selectedNoteCard()
    if (!notes || !card || !this.editable) return null
    const typed = rawName.trim().replace(/\.md$/i, '')
    // A name that cannot be used as typed is refused, never quietly replaced (`???` does not become Note.md).
    const refused = noteNameRefusal(typed)
    if (refused) return refused
    const stem = sanitizeNoteName(typed)
    const from = card.path
    const to = `${from.slice(0, from.lastIndexOf('/') + 1)}${stem}.md`
    if (to === from) return null
    this.finishEditing()
    await notes.flush()
    await this.autosaver.flush()
    let answer
    try {
      answer = await this.store.notes!.rename(from, to)
    } catch {
      return 'Yuriful can’t be reached.'
    }
    if (!answer.ok) return noteRefusalSentence(answer, stem)
    await this.followNoteRename(answer.from, answer.to, answer.updatedBoards)
    return null
  }

  /** Rule 67: the selected note's words before the outside change come back, as an edit (Undo takes the outside words back). */
  restoreOutsideChange() {
    const notes = this.notes
    const card = this.selectedNoteCard()
    const before = card && notes?.outsideBefore(card.path)
    if (!notes || !card || before == null || !this.editable || this.busy) return
    this.finishEditing()
    // The file gets the words before back byte for byte (its line endings included).
    notes.restoring(card.path)
    const td = textDataOf(card.obj)
    if (td) this.text.showContent(card.obj, contentOfBlocks(noteDocToBlocks(readNoteMarkdown(before), td.font), td))
    notes.dismissOutside(card.path)
    this.commit()
  }

  dismissOutsideChange() {
    const card = this.selectedNoteCard()
    if (card) this.notes?.dismissOutside(card.path)
  }

  /** T10: a binned note back in `notes/`; a missing card of it is read again. Gives a sentence when refused. */
  async restoreBinnedNote(binId: string): Promise<string | null> {
    if (!this.store.notes) return null
    try {
      const answer = await this.store.notes.restore(binId)
      if (!answer.ok) return noteRefusalSentence(answer, 'This note')
      this.notes?.revive(answer.path)
      return null
    } catch {
      return 'Yuriful can’t be reached.'
    }
  }

  openNotePicker(mode: 'place' | 'relink') {
    if (!this.notes) return
    this.finishEditing()
    this.setState({ notePicker: mode })
  }

  closeNotePicker() {
    if (this.state.notePicker !== null) this.setState({ notePicker: null })
  }

  // ---- save / notices ---------------------------------------------------------------------------

  retrySave() {
    void this.autosaver.retry()
  }

  notify(kind: Notice['kind'], message: string, opts: { undo?: boolean } = {}) {
    if (this.noticeTimer) clearTimeout(this.noticeTimer)
    const id = ++this.noticeSeq
    this.setState({ notice: { id, kind, message, ...(opts.undo && { undo: true }) } })
    this.noticeTimer = setTimeout(() => {
      if (this.state.notice?.id === id) this.setState({ notice: null })
    }, kind === 'error' || opts.undo ? 10000 : 5000)
  }

  dismissNotice() {
    this.setState({ notice: null })
  }

  /** True when `files` is a drag payload we can import. */
  static hasFiles(dt: DataTransfer | null): boolean {
    return !!dt && Array.from(dt.types ?? []).includes('Files')
  }
}

/** Folds a frame's scale into its size: frames are always at scale 1 between gestures. */
function bakeFrame(frame: FabricObject) {
  frame.set({
    width: roundPositive(frame.width * Math.abs(frame.scaleX)),
    height: roundPositive(frame.height * Math.abs(frame.scaleY)),
    scaleX: 1,
    scaleY: 1,
  })
  frame.setCoords()
}

/** Two stored crops (undefined: the whole image) are the same. */
const sameCrop = (a: CropRect | undefined, b: CropRect | undefined) =>
  a === b || (a !== undefined && b !== undefined && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height)

const sameViewport = (a: Viewport, b: Viewport) =>
  a.zoom === b.zoom && a.panX === b.panX && a.panY === b.panY

/** When a note was changed outside, as its badge says it: the time of day, in hours and minutes. */
function noteTime(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/** Corner (and side) scaling, as opposed to moving, rotating or changing a text's wrap width. */
function isScaleAction(transform: Transform): boolean {
  return transform.action === 'scale' || transform.action === 'scaleX' || transform.action === 'scaleY'
}

/** Removes any video whose asset id is in `assets` (originals and duplicates), detaches its captions, and drops its wires. */
function scrubUnbackedVideos(scene: Scene, assets: ReadonlySet<string>): Scene {
  const drop = new Set<string>()
  for (const o of scene.objects) {
    if (o.type === 'video' && assets.has(o.assetId)) drop.add(o.id)
  }
  if (drop.size === 0) return scene
  const objects = scene.objects
    .filter((o) => !drop.has(o.id))
    .map((o) => {
      if (o.type !== 'text' || !o.captionOf || !drop.has(o.captionOf)) return o
      const next = { ...o }
      delete next.captionOf
      delete next.captionSide
      delete next.captionPosition
      return next
    })
  const wires = scene.wires ? wiresWithout(scene.wires, drop) : undefined
  return { ...scene, objects, ...(wires && wires.length > 0 ? { wires } : { wires: undefined }) }
}
