/**
 * What the tab and the vault server say to each other (agent canvas, Slice 2 plan, rules 14 to 19
 * and 28). Types and names only: the server (`server/`) and the tab's store (`httpBoardStore.ts`)
 * both import them, so neither can drift from the other.
 *
 * Every route is under `/api/` and answers only a request rule 28 allows:
 *
 * - `GET  /api/vault`                    what this vault is (`VaultInfo`).
 * - `GET  /api/boards`                   every board in the folder (`BoardList`, Slice 3 plan, B8 to B10).
 * - `GET  /api/boards/<file>`            one board, for a load (`LoadAnswer`).
 * - `POST /api/boards/<file>/save`       a save (`SaveRequest`), answered with `SaveAnswer`.
 * - `POST /api/boards/new/save`          the first save of a new board, with `base: null` (B4, B4a).
 * - `GET  /api/assets/<file>`            one image file's bytes, exactly as stored.
 * - `PUT  /api/assets/<id>?board=<file>` a new image, before the save that names it, for that board or
 *                                        for `new`: an `ImageUpload` as one line of JSON, a line feed,
 *                                        then the image's bytes exactly as they are.
 * - `POST /api/boards/<file>/rename`     `{ id, title }`: the title changed as a save, then the file follows it (B19 to B23).
 * - `POST /api/boards/<file>/duplicate`  `{ id }`: a copy of the board as saved, under a new id (B35).
 * - `POST /api/boards/<file>/delete`     `{ id }`: the board into this computer's bin (B27).
 * - `POST /api/bin/<bin>/restore`        a board out of the bin (B30).
 * - `GET  /api/find?q=<words>`           what the board list's search found (`FindAnswer`, Slice 4 step 4e).
 * - `PUT  /api/boards/<file>/previews/<frameId>?id=<board id>`  a frame's picture (`PreviewAnswer`, Slice 6, rule L7).
 * - `GET  /api/boards/<file>/previews/<frameId>?id=<board id>`  that picture as stored.
 * - `GET  /api/live`                     the live link of open tabs and connected agents, a WebSocket (Slice 6, rule L8).
 * - `GET  /api/live/context`             what the most recently used tab shows (`LiveContextAnswer`).
 * - `POST /api/live/picture`             a picture drawn by an open tab (`LivePictureRequest`, `LivePictureAnswer`).
 * - `POST /api/boards/<file>/proposals`              a proposal from an agent (`ProposalDraftRequest`, `ProposalDraftAnswer`, Slice 7 A28).
 * - `GET  /api/boards/<file>/proposals?state=pending|all` a board's proposals, oldest first (`ProposalListAnswer`).
 * - `POST /api/boards/<file>/proposals/<id>/outcomes`     item decisions from the tab (`ProposalOutcomesRequest`, `ProposalOutcomesAnswer`).
 *
 * The four actions answer `ActionAnswer`. Rename, duplicate and delete carry an `ActionRequest`: the
 * id of the board the list's row showed, so that a row left showing a file another board has taken
 * since is refused (`other-board`) rather than acting on that board.
 *
 * `<file>` is a board file's whole name (`Moodboard.board.jsonl`), encoded as a path segment. A name
 * that is not a plain board file name is refused with 400 before anything is read.
 */
import type { WikiRename } from '../model/wikiLinks.ts'
import type { EntryAuthor } from './boardStore.ts'
import type { Op } from '../model/ops.ts'
import type { CompactOp } from '../model/opsCompact.ts'
import type { DraftChange, DraftImage, DraftVideo, ListedProposal, Proposal, ReuseChange } from '../model/proposals/index.ts'
import type { Hit } from '../model/reading/find.ts'

export const VAULT_API_FORMAT = 1

export interface VaultInfo {
  format: number
  /** The vault folder's own name, as the header shows it. */
  folder: string
  /** The device this server runs as (rule 22). */
  device: string
}

/** What a save or an image names for a board that has no file yet (B4). A board file is never named `new`: it ends in `.board.jsonl`. */
export const NEW_BOARD = 'new'

/**
 * One board file in the list (B8 to B10). `changed`: when the file was last written, in milliseconds
 * since the epoch. `id` and `title` are null unless the board can be read (`ok`); `busy`: another
 * program held the file as the list was read.
 */
export interface BoardRow {
  origin?: import('../model/boardFile.ts').BoardOrigin
  file: string
  id: string | null
  title: string | null
  changed: number
  state: 'ok' | 'newer' | 'unreadable' | 'busy'
  /** P11: how many proposals of this board still have an undecided item (0 for none). */
  pending: number
  /** How many questions of agents on this board wait for an answer; absent for none. The phone view's list alone counts them. */
  questions?: number
  /** True only on an agent-created board whose owner enabled direct agent edits. */
  directEdits?: boolean
}

/** A board in this computer's bin (step 3b). `bin` is the bin file's name. */
export interface DeletedRow {
  bin: string
  title: string
  deleted: number
}

/** The answer to `GET /api/boards`: most recently changed first, two of one time in file-name order. */
export interface BoardList {
  boards: BoardRow[]
  deleted: DeletedRow[]
}

/**
 * The answer to `GET /api/find?q=<words>` (Slice 4 step 4e, point 1): at most `FIND_PAGE_LIMIT` hits
 * in the order of R24, `more` when more were found, and the files of the boards that could not be
 * read, in file-name order.
 */
export interface FindAnswer {
  ok: true
  hits: Hit[]
  more: boolean
  notSearched: string[]
}

/** How many hits the board list's search gives at most (R42). */
export const FIND_PAGE_LIMIT = 50

/**
 * The answer to `GET /api/vault` (rule 28a): what the vault is, and `vault`, the key of this folder
 * on this computer. The tab keeps the key it was given as it started and sends it with every other
 * request as `VAULT_HEADER`, so a tab left open never saves into another folder.
 */
export type VaultAnswer = VaultInfo & { vault: string }

/** The header that carries the tab's vault key (rule 28c). */
export const VAULT_HEADER = 'X-Yuriful-Vault'

/** Marks a request as a phone's. The private link writes it on what it forwards and passes on none a page sent. */
export const PHONE_HEADER = 'X-Yuriful-Phone'

/** Rule 28d: the request's key is not this folder's. Nothing was read or written; `folder` is the folder Yuriful runs on now. */
export interface OtherVaultAnswer {
  ok: false
  error: 'other-vault'
  folder: string
  detail: string
}

export type LoadAnswer =
  /** No board file of that name is in `boards/`. */
  | { state: 'gone'; device: string }
  | { state: 'newer' | 'unreadable'; device: string; detail: string }
  /** Another program held the board file for the whole wait, so it could not be read (rule 24). */
  | { state: 'busy'; device: string; file: string }
  /** `outdatedPictures`: the frames whose saved picture an earlier `PREVIEW_DRAWING` drew; absent when there is none. `text` is the board file as it is on disk; `images` pairs each image the board names with its file in `assets/`, or null when it has none. */
  | { state: 'ok'; device: string; file: string; rev: string; text: string; images: Array<[id: string, file: string | null]>; directEdits?: boolean; outdatedPictures?: string[] }

/** One line of this computer's history of a board (rules 20 to 23), with its operations in full. On disk they are in the small form. */
export interface HistoryLine {
  v: 1
  /** Milliseconds since the epoch. */
  at: number
  author: EntryAuthor
  /** The revision it starts from: the line before's `rev`, null on the first line. */
  base: string | null
  /** The revision it produced. */
  rev: string
  ops: Op[]
}

/**
 * A save. `base` is the revision the tab saved against (null: nothing stored); `mine` are revisions
 * this tab sent in saves whose answer never came (rule 19): finding one of them stored is not a
 * conflict. `rev` is the revision the board file must have afterwards (rule 14a). Exactly one of
 * `ops` (the small form of the change from `base`) or `text` (the whole board file) gives the board;
 * `ops` may come with `text` for the history line.
 */
export interface SaveRequest {
  base: string | null
  /**
   * The board's own id ("A save says which board it is for"): when the file named is not there, or
   * holds another board, the board is looked for by this id. Absent: by the file name alone.
   */
  id?: string
  mine?: string[]
  rev: string
  ops?: CompactOp[]
  text?: string
  author?: EntryAuthor
  at?: number
  /**
   * The rows of a waiting proposal this save applies, with what they made: a phone's Accept. The board and the
   * outcomes are stored as one decision, or neither is. A phone's save must carry it. A computer's never does.
   */
  accept?: ProposalAcceptance
}

/** Every outcome is `accepted`. */
export interface ProposalAcceptance {
  proposal: string
  outcomes: ProposalOutcomeEntry[]
}

export type SaveAnswer =
  | { ok: true; rev: string; file: string }
  /** The board stored is not `base` (nor one of `mine`). `outside` is true when the board there was not written by Yuriful on this computer. */
  | { ok: false; error: 'conflict'; outside: boolean }
  | { ok: false; error: 'newer'; detail: string }
  /** The operations did not give exactly `rev`: send the whole board (rule 14a). */
  | { ok: false; error: 'need-board' }
  /** The board names images the vault does not hold; nothing was written. */
  | { ok: false; error: 'missing'; ids: string[] }
  | { ok: false; error: 'unstorable'; detail: string }
  /** The board file is held by another program (rule 17); the board was not written. */
  | { ok: false; error: 'busy'; file: string }
  /** Rule W1: the folder refused a write the save or image needed; nothing of the board was written. Sent with status 507. */
  | CannotWriteAnswer
  | { ok: false; error: 'bad-request'; detail: string }
  /** B32: the board lies in this computer's bin and not in `boards/`. Nothing was written. Sent with status 410. */
  | { ok: false; error: 'deleted' }
  /** Only a phone's save: a tab has the board open with something unsaved in it. Nothing was written. Sent with status 409. */
  | { ok: false; error: 'being-edited' }
  /** Only a save with `accept`: a row it names was already accepted or rejected. Nothing was written. Sent with status 409. */
  | { ok: false; error: 'decided' }
  /** Only a save with `accept`: another proposal has replaced the one it names. Nothing was written. Sent with status 409. */
  | { ok: false; error: 'superseded' }

/**
 * What rename, duplicate, delete and restore answer: the file afterwards (for delete, the entry in the
 * bin), a refusal of a save's kinds, or `other-board`: the file a rename, duplicate or delete named
 * holds a board whose id is not the request's `id`, and nothing was changed (sent with status 409).
 */
export type ActionAnswer =
  | { ok: true; file: string }
  | Exclude<SaveAnswer, { ok: true } | { error: 'need-board' | 'missing' | 'being-edited' | 'decided' | 'superseded' }>
  | { ok: false; error: 'other-board' }

/**
 * The body of a rename, duplicate or delete: `id` is the id the list's row had, or null when it had
 * none (a row that is `busy` or `unreadable`). A rename's also carries the new `title`.
 */
export interface ActionRequest {
  id: string | null
  title?: string
  /** Optional agent session run id for agent-initiated renames. */
  run?: string
}

/** Body of `POST /api/boards/<file>/direct-edits`. */
export interface DirectEditsRequest {
  id: string | null
  enabled: boolean
}

export type DirectEditsAnswer =
  | { ok: true; directEdits: boolean }
  | Exclude<ActionAnswer, { ok: true }>

/**
 * Rule W2: what stopped a write, told apart by the code the system gave: `permission` for `EACCES`,
 * `EPERM` and `EROFS`; `full` for `ENOSPC` and `EDQUOT`; `other` for any other.
 */
export type CannotWriteReason = 'permission' | 'full' | 'other'

/**
 * Rule W1. `place` is the folder that could not be written, as a path from the vault folder with
 * forward slashes (`Morning references/boards`), or the vault folder's name alone when it is the
 * vault folder itself: it always starts with the vault folder's name. `code` is the system's (`EACCES`).
 */
export interface CannotWriteAnswer {
  ok: false
  error: 'cannot-write'
  reason: CannotWriteReason
  place: string
  code: string
}

/** What comes with a new image. `ids` are every image the board being saved names, so an image whose id has the same letters and digits as another of them is refused (rule 12). */
export interface ImageUpload {
  name: string
  source?: string
  agentDescription?: string
  type: string
  base: string | null
  /** The board's own id, as in `SaveRequest`. */
  id?: string
  mine?: string[]
  ids: string[]
}

export type ImageAnswer = { ok: true; file: string } | Exclude<SaveAnswer, { ok: true } | { error: 'need-board' | 'missing' | 'being-edited' | 'decided' | 'superseded' }>

/** The cookie that carries the access token (rule 28). */
export const TOKEN_COOKIE = 'yuriful_token'

/**
 * The same token in a cookie named after the vault's key (rule 28e). Cookies are kept per computer
 * name, not per port, so the page of another folder at this address replaces `TOKEN_COOKIE`; this
 * one stays, and a tab left open reaches its own folder again when Yuriful runs on it.
 */
export const vaultTokenCookieName = (key: string) => `${TOKEN_COOKIE}_${key}`

/**
 * Rule L7 of the Slice 6 plan: a frame's picture, drawn by the tab after a save is written.
 *
 * - `PUT /api/boards/<file>/previews/<frameId>?id=<boardId>`: the picture's bytes (`image/webp`, or
 *   `image/png` from a browser that cannot encode WebP), at most `PREVIEW_UPLOAD_LIMIT`, with the board
 *   revision it was drawn from in `PREVIEW_REVISION_HEADER` (absent: not known) and the tab's
 *   `PREVIEW_DRAWING` in `PREVIEW_DRAWING_HEADER` (absent: a build before it). Answers `PreviewAnswer`.
 * - `GET /api/boards/<file>/previews/<frameId>?id=<boardId>`: the picture as stored, with when it was
 *   drawn (`PREVIEW_UPDATED_HEADER`, milliseconds since the epoch) and its revision; 404 when there is none.
 *
 * `id` is the board's own id, as in `SaveRequest`. A frame that is not on the board as stored is refused
 * (`no-frame`, 404): a picture never outlives its frame.
 */
export const PREVIEW_REVISION_HEADER = 'X-Yuriful-Revision'
export const PREVIEW_UPDATED_HEADER = 'X-Yuriful-Updated-At'
export const PREVIEW_DRAWING_HEADER = 'X-Yuriful-Drawing'
/**
 * Which version of the drawing code makes frame pictures. Raise it when pictures already saved may be
 * wrong: one with a lower number, or none, is drawn again when its board is next opened. Pictures
 * without a number are from before 2, when Safari drew text at the wrong size.
 */
export const PREVIEW_DRAWING = 2
export const PREVIEW_UPLOAD_LIMIT = 16 * 1024 * 1024

export type PreviewAnswer =
  | { ok: true; file: string; width: number; height: number; updatedAt: number }
  | { ok: false; error: 'no-frame' }
  | Exclude<ImageAnswer, { ok: true }>

// ---- The live link (Slice 6 plan, rules L8 to L11; spec rules 31 to 33, section 7.1 V1) ----------

/**
 * `GET /api/live` upgrades to a WebSocket, under rule 28 like every route. A tab connects with
 * `?role=tab&board=<file>&tabId=<id>&vault=<key>`, an agent's tools with `?role=agent&name=<client name>`.
 * A tab sends `LiveTabMessage`s and hears `LiveServerMessage`s; an agent sends nothing and only keeps
 * the link open, so the header can say it is connected. A phone's page asks for a tab, and the private link
 * attaches it as `?role=viewer`: it hears what a tab hears, and what it sends is dropped.
 */
export const LIVE_PATH = '/api/live'

/** Names the agent asking `/api/live/context` or `/api/live/picture`, so the open tabs' headers pulse (V1). */
export const AGENT_HEADER = 'X-Yuriful-Agent'

/** What a tab shows now. `visibleIds`: the frames and items any part of which is in view, back to front. */
export interface LiveContext {
  boardFile: string
  boardId: string
  selectedIds: string[]
  visibleIds: string[]
  viewport: { zoom: number; panX: number; panY: number }
  canvasSize: { width: number; height: number }
  /** The tab's window has the focus and the page is shown. */
  active: boolean
  /** True while the tab has unsaved edits, a save in flight, or an open gesture/text/crop/field edit. */
  busy?: boolean
  /** The tab has stopped saving for good: it is `busy`, but has no save to come. */
  readOnly?: boolean
  /** When the tab took this, milliseconds since the epoch. */
  at: number
}

/** A frame or item a picture labelled, with the code drawn on it. */
export interface LiveLegendEntry {
  code: string
  id: string
  kind: 'frame' | 'image' | 'text'
}

export interface LivePictureRequest {
  /** The board the picture is of, by file; absent: the board the most recently used tab shows. */
  boardFile?: string
  /** `viewport`, `selection`, a frame (id, code or name) or item ids and codes separated by commas. */
  target: string
  labels?: boolean
  width?: number
}

export type LiveTabMessage =
  | ({ type: 'context' } & LiveContext)
  | { type: 'render-response'; requestId: string; ok: true; mimeType: string; dataBase64: string; width: number; height: number; legend: LiveLegendEntry[] }
  | { type: 'render-response'; requestId: string; ok: false; error: string }

/**
 * N14 and T9 of the Slice 5 plan: a change to a note, told to every open tab. `note-changed` and
 * `note-deleted` come from the watcher of `notes/` (changes made outside Yuriful; Yuriful's own writes
 * are not told); `note-renamed` comes from the watcher (renamed outside, no `updatedBoards`) or from a
 * rename made in a tab (`updatedBoards`: the board files whose cards now name `to`).
 */
export type LiveNoteMessage =
  | { type: 'note-changed'; path: string; revision: string; content: string; mtimeMs: number }
  | { type: 'note-deleted'; path: string }
  | { type: 'note-renamed'; from: string; to: string; updatedBoards?: string[] }
  | { type: 'links-renamed'; source: string; changes: WikiRename[]; updatedBoards: string[] }

/** Sent to tabs and phones when an agent or a phone changes a board (or its direct edits are switched), and to phones alone when the computer or a Mac does. */
export interface LiveBoardMessage {
  type: 'board-changed'
  boardId: string
  boardFile: string
  base?: string
  rev?: string
  title?: string
  directEdits?: boolean
  agent?: string
}

export type LiveServerMessage =
  | { type: 'agents'; agents: Array<{ id: string; name: string }> }
  | { type: 'pulse'; agent: string; what: 'context' | 'picture'; at: number }
  | { type: 'render-request'; requestId: string; target: string; labels: boolean; width: number }
  | { type: 'requests'; boardFile: string }
  | { type: 'inbox' }
  | { type: 'agent-inbox' }
  | { type: 'proposals'; boardFile: string }
  | LiveBoardMessage
  | LiveNoteMessage

// ---- Notes (Slice 5 plan, N12 and N13, T1 and T5 to T10) -----------------------------------------

/** Vault-wide agent activity surfaced in Inbox (`GET /api/agent-inbox`). */
export interface AgentInboxProposal {
  boardId: string
  boardFile: string
  boardTitle: string
  proposalId: string
  agent: string
  reason: string
  waiting: number
  at: number
}

export interface AgentInboxQuestion {
  boardId: string
  boardFile: string
  boardTitle: string
  requestId: string
  targetId: string
  agent: string
  words: string
  choices: string[]
  at: number
}

export interface AgentInboxBoard {
  boardId: string
  boardFile: string
  boardTitle: string
  agent: string
  request: string
  at: number
}

export interface AgentInboxCompleted {
  boardId: string
  boardFile: string
  boardTitle: string
  requestId: string
  targetId: string
  question: string
  agent: string
  answer: string
  at: number
  hasProposal: boolean
}

export interface AgentInboxAnswer {
  ok: true
  proposals: AgentInboxProposal[]
  questions: AgentInboxQuestion[]
  boards: AgentInboxBoard[]
  completed: AgentInboxCompleted[]
}

/** A note in `notes/` (`GET /api/notes`): its path relative to `notes/`, its first line, when it last changed. */
export interface NoteRow {
  path: string
  firstLine: string
  modifiedAt: number
  size: number
}

/** A note in this computer's note bin. */
export interface DeletedNoteRow {
  id: string
  path: string
  deletedAt: number
}

export interface NoteListAnswer {
  ok: true
  notes: NoteRow[]
  deleted: DeletedNoteRow[]
}

/** What the note routes refuse with: `exists` (a name taken), `not-found`, `busy` (held), `conflict` (a stale save), `bad-path`, `cannot-write`. */
export type NoteRefusal =
  | { ok: false; error: 'bad-path'; detail?: string }
  | { ok: false; error: 'not-found' | 'busy' | 'exists'; path?: string; message?: string }
  | { ok: false; error: 'conflict'; path: string; content: string; revision: string }
  | (CannotWriteAnswer & { message?: string })

export type NoteReadAnswer = { ok: true; path: string; content: string; revision: string; size: number; modifiedAt: number } | NoteRefusal
export type NoteWriteAnswer = { ok: true; path: string; revision: string; modifiedAt: number; size: number } | NoteRefusal
export type NoteRenameAnswer = { ok: true; from: string; to: string; revision: string | null; updatedBoards: string[] } | NoteRefusal
/**
 * T7: a note into the bin. With `onlyIfUnreferenced`, the server first looks for a card of the note on
 * any board in `boards/` but `ignoreBoard`; when there is one, nothing is moved (`binned: false`).
 */
export type NoteDeleteAnswer = { ok: true; binned: true; binId: string; path: string } | { ok: true; binned: false; path: string } | NoteRefusal
export type NoteRestoreAnswer = { ok: true; path: string; binId: string; revision: string | null } | NoteRefusal

export type LiveContextAnswer = { ok: true; context: LiveContext } | { ok: false; reason: 'no-tab' }

export type LivePictureAnswer =
  | { ok: true; boardFile: string; mimeType: string; dataBase64: string; width: number; height: number; legend: LiveLegendEntry[] }
  /** `no-tab`: no tab has that board open; `target`: the tab could not draw it (`message` says why); `timeout`, `tab-closed`: the tab did not answer. */
  | { ok: false; reason: 'no-tab' | 'target' | 'timeout' | 'tab-closed' | 'bad-request'; message: string }

/** The width of a live picture in pixels (L11). */
export const PICTURE_WIDTH = { min: 256, max: 2048, default: 1024 } as const

// ---- Proposals (Slice 7 plan, rules A1, A28, A29, A30, T3, T4) -----------------------------------

/**
 * Body of `POST /api/boards/<file>/proposals` (A28, T4): a one-line reason (1 to 200 characters),
 * the agent's draft changes, an optional session run id (A33), and an optional map of uploaded or
 * refused images keyed by the `file` path in `add-image` changes (T4). A proposal with `supersedes` or
 * `request` always waits for the owner, also where agents may edit the board directly.
 */
export interface ProposalDraftRequest {
  reason: string
  changes: Array<DraftChange | ReuseChange>
  /** The proposals of this board it replaces. */
  supersedes?: string[]
  /** The owner's open request it is one alternative for. */
  request?: string
  model?: string
  run?: string
  /** Names the preview pass kept for this submission alone. Never stored. */
  passId?: string
  images?: Record<string, DraftImage>
  videos?: Record<string, DraftVideo>
}

/** Route-level refusals shared by the proposal endpoints. */
export type ProposalRefusal =
  /** `superseded`: another proposal has replaced it, or one it would replace. `waiting-changed`: what other proposals would add is not what the preview was placed around. Both sent with status 409. */
  | { ok: false; error: 'bad-request' | 'not-found' | 'busy' | 'newer' | 'unreadable' | 'superseded' | 'waiting-changed'; detail: string }
  | CannotWriteAnswer

/** Answer to `POST /api/boards/<file>/proposals` (A28): 201 with the stored proposal, 422 with `readDraft` refusals, or a route refusal. */
export type ProposalDraftAnswer =
  | { ok: true; proposal: Proposal }
  | { ok: false; error: 'invalid-draft'; refusals: string[] }
  | ProposalRefusal

/**
 * Answer to `GET /api/boards/<file>/proposals?state=pending|all` (A28): oldest first. `images` (T39) gives, for
 * every `add-image` row of the proposals listed, the image's id and its file in `assets/`, or null when that file
 * is gone, in the form `LoadAnswer.images` uses.
 */
export type ProposalListAnswer =
  | { ok: true; proposals: ListedProposal[]; images: Array<[id: string, file: string | null]>; videos?: Array<[id: string, file: string | null]> }
  | ProposalRefusal

/** One item decision sent by the tab to `POST /api/boards/<file>/proposals/<id>/outcomes` (A28, T3). */
export interface ProposalOutcomeEntry {
  n: number
  state: 'accepted' | 'rejected'
  /** T3: the record id created by an accepted `add-text`, `add-image` or `add-frame`. */
  made?: string
}

/** Body of `POST /api/boards/<file>/proposals/<id>/outcomes` (A28, T3). */
export interface ProposalOutcomesRequest {
  outcomes: ProposalOutcomeEntry[]
}

/** Answer to `POST /api/boards/<file>/proposals/<id>/outcomes` (A28): all or nothing. */
export type ProposalOutcomesAnswer =
  | { ok: true; proposal: Proposal }
  | { ok: false; error: 'invalid-outcomes'; refusals: string[] }
  | ProposalRefusal
