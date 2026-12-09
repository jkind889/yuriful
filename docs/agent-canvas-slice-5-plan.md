# Agent canvas, Slice 5: notes as files

**Status:** All owner decisions settled (D1–D3, D11, Spike 1 questions 1–9 on 6 December 2026, section 10.1 rules T1–T11 on 8 December 2026). **Base:** `spike/agent-canvas-0` at `6d3c9715` (same tree as `feat/agent-canvas-slices-3-4`). **Reads with:** [the specification](agent-canvas-spec.md) (sections 4.2, 5, 10, 10.1 and 13), [the Spike 1 findings](agent-canvas-spike-1-findings.md), [the Slice 4 plan](agent-canvas-slice-4-plan.md), and [the Slice 6 plan](agent-canvas-slice-6-plan.md) (reuses Slice 6's live WebSocket for outside file updates).

"Spec rule 62" means a rule of the specification. "T1" means a settled rule in spec section 10.1. Plan rules below are N1 to N35.

## What changes for the person using the canvas

- **Turn any text card into a plain `.md` file under `notes/`** with **Turn into note** in the selection panel. A small name field opens pre-filled from the first line (Enter creates, Escape cancels).
- **Place existing notes on any board** with **Add note…**, which lists files under `notes/` and also has a **Recently deleted** section to restore binned notes.
- **Edit notes on the canvas, in Obsidian, or via an agent.** Typing in a note card saves directly to the `.md` file, changing only the lines you touched and leaving tables, front matter, H4–H6, footnotes and other Markdown intact.
- **Outside changes never lose work.** While you are not editing a note card, an outside edit updates the card immediately, marks it "changed outside" with the time, and lets you inspect before/after or restore in one click. While you are editing, outside changes merge line by line without moving your caret off your word, keeping both versions on a same-line clash.
- **Rename, copy and delete behave cleanly.** Renaming a note in the selection panel renames the file and updates every card on every board. Duplicate / Alt-drag / copy-paste makes a new file (`Name 2.md`). Deleting a note's last card moves the file to the bin with an Undo banner and no prompt. A file deleted or renamed outside leaves its card on the board read-only as "missing note" with its last known words and a picker to relink it.
- **Canvas texts gain two upgrades alongside notes:** `Shift+Enter` inserts a line break inside a paragraph, list item or quote; web links (`http://`, `https://`) work in text alongside frame links.

## Settled low-priority design choices (reported to the owner at slice boundary)

1. **How a board file refers to a note (spec 10.1):** `TextRecord` stores `noteFile?: string`, the forward-slash path relative to `notes/` (e.g. `"Pressing notes.md"` or `"albums/Sleeve notes.md"`), plus the card's last known `text` / `blocks` as fallback for missing notes (spec rule 69). No hidden ID index is needed: the board file stays self-contained and Git-diffable, an external rename naturally triggers rule 69 ("missing note" + relink), and an in-app rename (T9) renames the file and updates `noteFile` across all boards in `boards/` in one serialized vault step.
2. **Oversized note file threshold (Spike 1):** a `.md` file over 256 KB opens as a single raw block (never blocking the main thread or parser), preserving every byte on save.
3. **New dependencies:** `mdast-util-from-markdown` plus its MIT GFM/frontmatter extensions chosen by Spike 1 (`micromark-extension-gfm-strikethrough`, `micromark-extension-gfm-task-list-item`, `micromark-extension-gfm-table`, `micromark-extension-gfm-footnote`, `micromark-extension-frontmatter`, `mdast-util-gfm-strikethrough`, `mdast-util-gfm-task-list-item`, `mdast-util-gfm-table`, `mdast-util-gfm-footnote`, `mdast-util-frontmatter`), 23.9 KB gzipped total, MIT licensed throughout, browser and Node compatible.
4. **UI layouts for Turn into note, Add note… picker and selection panel note controls:** reuse the existing inline rename input (`BoardList` / `Inspector`) and popover list (`BoardMenu` / `BoardSearch`) styling in `src/styles.css`, keeping all controls inside existing panels with zero new top-level chrome clutter.

## Rules

### Pure Markdown note engine (Step 5a)

- **N1. Standard grammar (D11, Spike 1 M1–M6):** Real Markdown (CommonMark 0.31.2 + GFM strikethrough with `{ singleTilde: false }`, task lists, tables, footnotes, YAML/TOML frontmatter). Paste (`markdownPaste.ts`) and typing shortcuts are not touched.
- **N2. Inline HTML allowlist (spec rule 63, D2, T2):** Only `<u>…</u>` and `<span data-font="<font>">…</span>` are parsed as formatting marks (where `<font>` is a valid `FontId` or display font name mapped canonically — note T2 shows `<span data-font="Playfair Display">` for Display or font id; accept both font id and display name on read and write canonically per T2!). All other inline HTML keeps its line/block verbatim as raw text.
- **N3. Hand-wrapped paragraphs & hard breaks (Spike 1 Q1, Q2, T2):** Lines of a paragraph separated by a newline in the file are shown as separate lines (`hardBreak`) in the card. A break created in Yuriful (`Shift+Enter`) is written as a plain newline; an existing break in the file keeps its form (two spaces, backslash, or plain newline) when untouched.
- **N4. Preserved constructs (spec rule 65, Spike 1 Q3, Q5–Q8):**
  - Headings level 4–6 (`####`–`######`): kept verbatim as raw blocks.
  - Tables, frontmatter, footnotes, link reference definitions, other HTML blocks: kept verbatim as raw blocks.
  - HTML comments (`<!-- … -->`): kept as `htmlComment` blocks, rendered dimmed.
  - Standalone image line (`![alt](path)`): parsed as `noteImage` block (vault-relative path only; images inside sentences or external URLs stay raw/text).
  - Ordered lists starting at `0`: allowed (`start: 0`).
  - Nested quotes up to depth 6: kept.
  - Web links (`[text](https://...)` / `http://...`): parsed as inline `webLink` marks.
- **N5. Quiet tidying on save & Turn into note (Spike 1 Q9, T2, T4):**
  - Empty checklist items and empty paragraphs at spacing boundaries are tidied cleanly (an empty paragraph used as spacing writes one blank line per T2; empty checklist item dropped).
  - Leading/trailing spaces inside bold/italic/strike move outside the markers (`**Warm** grain`).
  - Frame links are stripped to their plain words on Turn into note with no warning (T4).
  - A divider as the first block is written `***`, never `---`.
  - Code blocks that already carry a language tag in the file preserve their opening/closing fence lines when their code is edited; new code blocks carry no language tag.
- **N6. Differential saving (spec rule 66, Spike 1 M3):**
  - Reading and writing a note without edits returns the exact original bytes (LF and CRLF both preserved).
  - Editing one block/line changes only the lines of that block/item; every untouched top-level block, list item, quote child, code fence, gap and raw block is emitted verbatim from its original source lines.
  - Structural edits (inserting, deleting, splitting, merging or reordering blocks) preserve every untouched block verbatim and emit clean Markdown for the new/modified blocks.
  - Files over 256 KB open as a single raw block (never crashing or freezing).
- **N7. Three-way line-by-line merge (spec rule 68, T3):**
  - `mergeNoteLines(base, local, external, localCaret)` compares `local` and `external` against `base` line by line (LCS diff).
  - Non-overlapping edits on different lines both apply.
  - Identical edits on the same line produce one line.
  - Same-line clash (both modified differently): local line stays, external line is placed directly beneath it marked `changedOutside: true`.
  - Local edited / external deleted: local line stays, marked `changedOutside: true`.
  - Local deleted / external edited: external line stays, marked `changedOutside: true`.
  - Pure reorder of untouched paragraphs by external: external order wins.
  - External full rewrite while local changed one line: external lines with local changed line kept beside it, marked.
  - Caret offset inside an unchanged or locally edited word tracks accurately when lines are inserted/deleted above it.
- **N8. File naming (T1):** Reuses `vaultNames.ts`'s safe board-title sanitizer (`sanitizeNoteName`), taking the first non-empty line stripped of leading `#` heading markers and inline formatting, cut to 60 characters, falling back to `Note` when empty or Windows-reserved (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`), appending ` 2`, ` 3`, … when taken (case-insensitive check against `notes/`).

### Text engine & board model extensions (Step 5b)

- **N9. `BlockNode` and `InlineRun` additions:**
  - `InlineRun`: add optional `url?: string` (web link, `http://` or `https://`, mutually exclusive with frame `link`) and allow `hardBreak` (`{ type: 'hardBreak' }` inside paragraph/heading content, or explicit `\n` token — kept canonical in `textDoc.ts`).
  - `BlockNode`: add `rawBlock` (`{ type: 'rawBlock'; text: string }`), `htmlComment` (`{ type: 'htmlComment'; text: string }`), `noteImage` (`{ type: 'noteImage'; raw: string; alt: string; src: string }`), and allow `orderedList.start === 0`.
  - `TextRecord`: add optional `noteFile?: string` (relative path under `notes/`, normalized forward slashes, no `..`, must end in `.md`).
  - `DOC_VERSION` / `StoredDoc`: boards with note cards (`noteFile`) or new block kinds remain valid through `parseDoc`/`serializeDoc`/`boardFile`/`ops`/`opsCompact`; older IndexedDB format stays unchanged when unused.
- **N10. ProseMirror editing rules:**
  - `Shift+Enter` inserts a `hardBreak` inside paragraphs, headings, list items and quotes (both canvas texts and notes).
  - Clicking a `noteImage` enters raw-line edit mode for that line; clicking away re-parses it (still an image -> renders vault image; otherwise -> ordinary text; missing file or external URL -> stays text).
  - `rawBlock` renders in monospace/plain text and preserves its lines verbatim.
  - `htmlComment` renders dimmed and preserves its lines verbatim.
  - Web links open on Ctrl/Cmd+click (`window.open(..., '_blank', 'noopener,noreferrer')`) when not editing text.
- **N11. Reading form & search (T11):**
  - In `boards/<name>.md`, a note card writes `Note: notes/<path>, "<first line>"` (or `Note: notes/<path>` when empty) followed by its anchor (`^id`).
  - `read_board` / `read_item` (MCP & CLI) can inline fresh note content from disk (`notes/<path>`), falling back to the card's last known text if the file is missing.
  - `find` searches note file content referenced by note cards (and notes in `notes/`).

### Server note storage, bin, watcher & API (Step 5c)

- **N12. Disk layout & safety:**
  - Notes live under `notes/` (freely nested `.md` files). Path traversal (`..`, absolute paths, symlink escape outside `notes/`, non-`.md` extensions) is strictly refused.
  - Binned notes live under `.yuriful/local/<device>/note-bin/` (matching board-bin pattern from Slice 3), storing original relative path and deletion timestamp.
  - Every write uses atomic `writeFlushed` + Windows `replaceWithRetry` (from `server/files.ts`), returning revision = SHA-256 of bytes, refusing stale writes (`409 conflict`) and held files (`503 busy`).
- **N13. Routes (all under rule 28 auth & `X-Yuriful-Vault` guard):**
  - `GET /api/notes` — lists all `.md` files under `notes/` (path, firstLine, modifiedAt) and `deleted` (binned notes with id, path, deletedAt).
  - `GET /api/notes/<path>` — reads raw Markdown text, revision hash, and size.
  - `POST /api/notes` — creates a new `.md` file under `notes/` (`{ name, content }`, refuses if taken unless `unique: true` requested).
  - `PUT /api/notes/<path>` — saves Markdown (`{ content, baseRevision }`, conflict-checked).
  - `POST /api/notes/rename` — renames `from` -> `to` (refuses if `to` exists or file held), updates `noteFile` in every board under `boards/` that references `from`, updates their reading files, and notifies open tabs over WebSocket (T9).
  - `POST /api/notes/delete` — moves `notes/<path>` to note-bin, returns `{ binId, path }` (T7).
  - `POST /api/notes/restore` — restores binned note `{ binId }` to `notes/<path>` (or unique suffix if name was taken meanwhile) (T10).
  - `GET /api/notes-assets/<path>` — serves vault-local image files referenced by `noteImage` (strictly inside vault root, image MIME types only, never fetching from the web — Spike 1 Q5).
- **N14. File watcher (Spike 0 S8):**
  - Watches `notes/` recursively via `fs.watch`, with a 50 ms settle window per path, self-write suppression (by content hash + short window), and full directory rescan on watcher overflow/error.
  - Broadcasts `{ type: 'note-changed', path, revision, content, mtimeMs }`, `{ type: 'note-deleted', path }`, `{ type: 'note-renamed', from, to }` to connected tabs over Slice 6's `/api/live` WebSocket.
- **N15. Guide file (`AGENTS.md`):** Update the vault guide template to describe `notes/` alongside `boards/` and `assets/`.

### Canvas UI & Editor integration (Step 5d)

- **N16. Turn into note (T1, T4, T8):**
  - Selection panel shows **Turn into note** when a single non-note, non-caption text is selected in vault mode.
  - Clicking reveals an inline name field pre-filled via `sanitizeNoteName` (with `.md` suffix shown quietly). Enter creates `notes/<name>.md` and converts the card into a note card (`noteFile`) in one undo step (Undo removes the note file to bin and restores the inline text with any frame links intact). Escape cancels cleanly.
- **N17. Add note… picker & Recently deleted (T5, T10):**
  - Available in toolbar/menu in vault mode. Lists files under `notes/` (filterable, showing path and first line). Clicking places a note card at the viewport centre (or next free spot) as one undo step.
  - Below the list, a collapsible **Recently deleted** section lists binned notes, each with a **Restore** button.
- **N18. Duplicate, copy-paste & delete (T6, T7):**
  - Duplicating, Alt-dragging, or pasting a note card creates a new `.md` file (`<name> 2.md`) with the current content so copies are independent.
  - Deleting a note card when no other card (on this board or another) references that `noteFile` moves the file to the note-bin silently and shows a toast `"<name>.md moved to the bin"` with an **Undo** button (T7). Deleting a card when another placement exists removes only the card.
- **N19. Rename in selection panel (T9):**
  - When a note card is selected, the selection panel shows the note's filename as an editable field. Committing calls `POST /api/notes/rename`; on success all cards of that note update; on refusal (name taken / file held) shows the error inline and reverts the field.
- **N20. Outside changes (spec rules 67–69, T3):**
  - **Not editing:** card updates immediately; shows a subtle `"Changed outside · <time>"` pill. Clicking opens a popover showing before/after diff and a one-click **Restore** button (keeping previous content in history). Dismissing/acknowledging clears the badge.
  - **Editing:** runs `mergeNoteLines` live against the snapshot when editing began; updates ProseMirror state while preserving caret offset; clashed lines show a `"Changed outside"` indicator; in-edit Undo reverts only the user's typing while keeping the outside change (with restore available in history).
  - **Missing file:** card stays on the canvas showing last known words, read-only, with a `"Missing note"` pill and **Choose file…** button to relink to an existing `.md` file under `notes/`.

## Steps (each under ~1,500 lines, independently reviewed)

| Step | Scope | Key files | Depends on |
| --- | --- | --- | --- |
| **5a** | Pure Markdown note engine, differential writer, 3-way line merge, note naming + 200-seed property tests | `package.json`, `src/model/notes/*` | None (parallel with 6a) |
| **5b** | Text model & ProseMirror extensions (`hardBreak`, `webLink`, `rawBlock`, `htmlComment`, `noteImage`, `start: 0`, `noteFile`) + T11 reading form | `src/model/types.ts`, `textDoc.ts`, `boardFile.ts`, `ops.ts`, `reading/*`, `src/editor/textSchema.ts`, `textRules.ts`, `sceneLayer.ts` | 5a, 6a |
| **5c** | Server note CRUD, bin, cross-board rename, file watcher, WebSocket push, `/api/notes/*`, MCP `read_note` / `find` | `server/notes.ts`, `server/noteWatcher.ts`, `server/vault.ts`, `server/handler.ts`, `server/readingFolder.ts`, `server/readingTools.ts`, `server/guideFile.ts` | 5b, 6c |
| **5d** | Editor & UI integration: Turn into note, Add note… picker + bin, Duplicate/Delete-to-bin, Rename, Outside-change diff/restore, Live 3-way merge, Missing note relink + Playwright e2e | `src/editor/Editor.ts`, `src/editor/noteSync.ts`, `src/ui/Inspector.tsx`, `src/ui/NotePicker.tsx`, `src/ui/Toolbar.tsx`, `e2e/notes.spec.ts` | 5c |

## Stopping rule

Each step is done when the coordinator runs the full gate (`lint`, `typecheck`, `test`, `build`, plus `test:e2e` for browser-facing steps) on the merged commit and an independent reviewer reports no finding above low priority (nothing a person meets in ordinary use, and nothing that loses work, crashes or leaves a board or note unsavable). Remaining low-priority limits are recorded in `README.md`.
