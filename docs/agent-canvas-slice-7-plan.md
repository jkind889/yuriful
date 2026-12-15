# Agent canvas, Slice 7: proposals

**Status:** owner decisions settled (spec rules 39 to 50, section 8.1 rules P1 to P12, decisions D8 and D10). **Base:** `spike/agent-canvas-0` at `76468372`. **Reads with:** [the specification](agent-canvas-spec.md) (sections 4.1, 6, 8, 8.1 and 13), [the placement drawings](agent-canvas-placement-questions/make.cjs), [the Slice 6 plan](agent-canvas-slice-6-plan.md) (the live link and the tools this adds to) and [the Slice 5 plan](agent-canvas-slice-5-plan.md) (note cards).

"Spec rule 43" means a rule of the specification. "P4" means a settled rule of spec section 8.1. Plan rules below are A1 to A40.

## What changes for the person using the canvas

- **An agent can suggest changes to your board.** In T3 or a terminal you ask an agent to tidy a frame, fix a typo or add reference cards. Nothing on your board changes. The suggestion appears as a pending layer on the canvas: new cards ghosted where they would go, moves outlined at their destination, removals marked.
- **A list beside the canvas names each suggestion and why it was made.** You accept or reject one item, the items you tick, or the whole proposal. Each accept is one undo step, exactly as if you had made the change yourself.
- **A suggestion that no longer fits says so.** If you resized a photo the agent wanted to move, that item reads "B was resized since" and cannot be accepted; the rest of the proposal still can.
- **Proposals wait for you.** They survive a reload, and a board with proposals waiting shows a count in the Boards list and a dot on the Boards button.
- **An agent is told when a note's file is missing** (P12).

## Decisions made in this plan (reported to the owner; small unless marked)

1. **An agent can propose only while Yuriful is running on the folder.** Otherwise the tool answers `Yuriful is not running on <folder>. Start it to propose changes.` The proposal goes through the server (spec rule 14), so an open tab shows it at once. Writing the file directly while Yuriful is closed can be added later.
2. **An image is given as a file on this computer.** An agent that has an address downloads the picture first. Fetching from an address by the server arrives with Slice 9, which owns that safety rule (spec rules 54 and 83).
3. **"Put items in a frame" is a move whose destination is a frame.** The ten kinds of D8 are offered as nine kinds of change; nothing an agent could do is lost.
4. **"Delete an item" covers images and texts** (a caption goes with its image, a note's last card bins its file, as when you delete by hand). Deleting a frame or a wire is not proposable in the first version.
5. **A text card may be added as a note card** by naming an existing file under `notes/`, since you can do that by hand with "Add note…".
6. **The canvas shows marks and numbers; the buttons are in the list.** Each pending item carries a small number on the canvas that matches its row. Accept and Reject are in the list, not on the canvas. Proposed words are read in the list, beside the words that are there now.
7. **Accept acts on one item, on the ones you tick, or on all that can still be accepted.** Changed 10 December 2026: the owner expected tick boxes, so each row that can still be decided has one (rule A41). Accepting three ticked items is one undo step; accepting three one by one is three.
8. **Undo after Accept takes the change off the board and does not bring the item back as pending.** The proposal's record says accepted.
9. **An item that needs something another item adds is accepted with it.** A card proposed "in" a frame the same proposal adds reads "Accept with the frame", and both land in one undo step. If that frame was rejected, the card falls back as P10 says.
10. **A changed line keeps underline and fonts word by word.** Changed 10 December 2026 by the owner, who chose the exact rule over the coarse one ("if an agent adds new words then that should be in plain but editing an underlined/font words should keep the same styling"). Every line the agent left alone keeps all its formatting. In a line it changed, see rule T11.

## Rules

### What a proposal is (Step 7a)

- **A1. Stored form (spec rules 39, 49, 50).** One JSON file per proposal at `.yuriful/proposals/<board id>/<proposal id>.json`, outside `local/` so it travels with the folder:
  `{ v: 1, id, board, author: { kind: 'agent', name }, run, at, reason, base, items }`. `board` is the board's stable id, `run` the id of the agent's session, `at` milliseconds, `reason` one line of 1 to 200 characters, `base` the board's revision when the proposal arrived. An item is `{ n, kind, …, outcome? }` with `n` counted from 1 and `outcome: { state: 'accepted' | 'rejected', at }` once you have decided. A file is rewritten whole and atomically (`server/files.ts`).
- **A2. The nine kinds of item** and what each stores:

  | Kind | Fields | What the agent saw (`saw`) |
  | --- | --- | --- |
  | `add-text` | `words` (Markdown) or `note` (a file under `notes/`), `place?`, `name?` | |
  | `add-image` | `asset` (file name in `assets/`), `sourceWidth`, `sourceHeight`, `caption?`, `place?`, `name?` | |
  | `add-frame` | `title`, `width?`, `height?`, `place?`, `name?` | |
  | `add-wire` | `from`, `to` (frames), `arrow?` | |
  | `move` | `items` (ids), `place` | each item's position group |
  | `resize` | `item`, and `times` (0.1 to 10) or `width` (board units) | the item's position group |
  | `words` | `item` (a text), `words` (Markdown) | the text's words as Markdown |
  | `delete` | `item` (an image or a text) | the whole record |
  | `caption` | `image`, `words` | the caption's words, or none |

  `place` is one of `{ in: frame }`, `{ in: frame, after: item }`, `{ below: item }`, `{ beside: item }`, or absent for "wherever it fits" (spec rule 46). A reference is a stored id, or `#name` for something an earlier item of the same proposal adds.
- **A3. A proposal changes nothing (spec rule 40).** Receiving, listing, showing and rejecting a proposal never change the saved board, the undo history or the save state. Only Accept does, through the editor.
- **A4. What an agent may send (spec rule 45).** `readDraft(draft, board, lookup)` turns the agent's request into stored items or a list of refusal sentences; one bad item refuses the whole proposal, and every bad item is named. Refused: no changes or more than 100; an unknown kind or field; a target that is not on the board, or a name that fits two frames; a locked target; `move` of a caption alone (`A caption moves with its picture.`); `resize` of a caption, or one that would pass the editor's size limits; `words` on something that is not a text, on a missing note (`<file> is missing, so its words cannot be changed.`, P12), or words the note reader cannot hold (over `MAX_TEXT_LENGTH`); `delete` of a frame or wire; `caption` on something that is not an image; a wire that joins a frame to itself, or one that already exists; an image file that is missing, not an image the editor can import, or over the upload limit. Targets are named as `read_item` names them (`partOf`: id, label code, frame name).
- **A5. Words are Markdown.** `words` is read by the note reader of Slice 5 (`readNoteMarkdown`, `noteDocToBlocks`), the same grammar the reading tools write. For `words` on an existing text, lines are compared with the text's current Markdown (`lcsStringMatches`): an unchanged line keeps its blocks exactly, a new line is what the reader gives, and a changed line is what the reader gives with underline and fonts carried over word by word (decision 10, T11).

### Out of date (Step 7a; spec rule 43, P9, P10)

- **A6. Groups of stored fields.** *Position:* `left`, `top`, `angle`; a text's `width`, `height`, `minHeight`, `fontSize`; an image's `scaleX`, `scaleY`, `crop`; a frame's `width`, `height`. *Words:* a text's `text`, `blocks`, `spans`, `headings`, `noteFile`, and for a note card the words of its file. *Look:* `color`, `font`, `align`, `surface`. *Picture:* `assetId`. *Caption:* `captionOf`, `captionSide`, `captionPosition`, `captionBackground`. In no group, never compared: `id`, `code`, `frameId`, `drawnHeight`, `sourceWidth`, `sourceHeight`. `locked` is its own check (A8).
- **A7. `statusOf(item, proposal, board, noteWords)`** gives `pending`, `accepted`, `rejected`, or `out-of-date` with one sentence. It is pure, and the tab calls it on its live board, so an edit you have not saved yet counts.

  | Kind | Out of date when | Sentence |
  | --- | --- | --- |
  | `move`, `resize` | a target is gone | `B is gone.` |
  | | a target's position group differs from `saw` | `B was moved since.`, `B was resized since.` or `B was turned since.` (the first that applies of size, then angle, then position) |
  | `move` into or beside something | that frame or item is gone | `The frame is gone.` / `B is gone.` |
  | `words` | the text is gone; its words differ from `saw` | `B is gone.` / `B was edited since.`, with your words beside the proposed ones |
  | `delete` | the item is gone; any compared field differs | `C is gone.` / the sentence of the first group that differs (`C was moved since.`, `C was edited since.`, `C was restyled since.`, `C's picture was replaced since.`) |
  | `caption` | the image is gone; its caption's words differ from `saw` | `B is gone.` / `B's caption was changed since.`, with yours beside the proposed one |
  | `add-wire` | a frame is gone; the same wire now exists | `The frame is gone.` / `These frames are already joined.` |
  | `add-text`, `add-image`, `add-frame` | never | (A9) |

  A change in another group does not put an item out of date: a typo fix survives a colour change, a move survives an edit of the words. A thing the place refers to having moved is not out of date: the item is drawn against its new place.
- **A8. Locked since.** A target you locked after the proposal arrived is out of date: `B was locked since.`
- **A9. An addition whose place is gone falls back (P10).** A card proposed below, beside or in something that no longer exists, or that the same proposal offered and you rejected, is placed "wherever it fits" and its row says so: `B is gone, so this goes beside everything else.` It can still be accepted.
- **A10. How a thing is named in a sentence.** A frame by its name in quotes; a text by its first line, cut at 30 characters, in quotes; an image by its caption's first line, else its file name; with the label code after it when the item has one: `“Pressing notes” (GQ)`.

### Where a proposed item goes (Step 7a; spec rules 46, 47, P3 to P8)

- **A11. One set of pure functions,** in `src/model/proposals/placement.ts`, ported from the prototype the owner chose from ([make.cjs](agent-canvas-placement-questions/make.cjs): `near`, `clear`, `slide`, `firstInReadingOrder`). The scenes drawn for the owner are test fixtures: each function gives the position the chosen drawing shows.
- **A12. Sizes.** Below B: B's width (P3); a text is wrapped to it and an image scaled to it. Elsewhere a text takes the width new texts get today and an image is scaled as an imported one is at 100% zoom (`fitImageScale`, longest side 480). In a frame, anything wider than the frame's inside is brought down to it. A text's height at a width is measured by the tab (`DomScene.measureRecord`); the pure functions take it as a callback.
- **A13. The rules.** Below B with the space free: left edges in line, one gap under B (P3). Below B with something there: the first free place going down B's column (P4). Beside B: right of B, tops in line, further right until clear (P5). In a frame: the first gap it fits reading left to right, top to bottom; a full frame keeps its height and the item runs past the bottom edge (P6). Wherever it fits: right of everything on the board, level with the board's top (P7). Several items with the same place are placed one after another, each against those already placed (P8). The gap is one constant, `PLACE_GAP` (24 board units), for the styling pass to tune.
- **A14. A moved item keeps its size** and is placed by A13 with the board as it would be without it. A `move` of several items places them in the order given (P8).
- **A15. A wire's ends** are the facing edges: from the right edge to the left edge when the frames are further apart across than down, else bottom to top, turned round when the second frame is to the left or above.
- **A16. A new frame** is `DEFAULT_FRAME_SCREEN` (640 by 480) unless the agent gives a width and height, each held to the editor's limits.
- **A17. Positions are worked out when the layer is drawn and fixed when you accept (spec rule 46).** A pending item's position follows the board until then: move B and the card proposed below B follows.
- **A18. Ownership (spec rule 47).** An accepted addition or move placed below or beside something, or wherever it fits, is owned by the frame the existing rule gives it at that moment (`ownerAfterManipulation` on its centre), as if you had put it there. One placed "in" a frame is owned by that frame wherever its centre ends: past the bottom edge of a full frame (P6), or under another frame that overlaps it (settled 10 December 2026, when the tests and the first build disagreed). A frame the proposal adds owns nothing by being drawn.
- **A19. In a frame with layout** "below B" and "beside B" mean next after B in the order, and "in" means at the end (spec 8.1). This rule is built in Step 7e, after Slice 8's Step 8b.

### Accepting (Step 7a for the pure part, 7c in the editor; spec rules 42, 44, 45)

- **A20. `acceptItems(scene, items, resolved)`** is pure: it returns the scene with the items applied, given each addition's new id, size and position. What it returns always reads back through `serializeDoc` and `parseDoc` unchanged (spec rules 4 and 45).
- **A21. One accept action is one undo step,** made in your tab by the editor's own `commit`. Accept all applies every item that can still be accepted, in order, as one step; Accept ticked does the same for the ticked items (A41).
- **A22. Like every command (spec rule 42)** Accept finishes a text edit first, and does nothing before the board has loaded, on a read-only board, while a gesture is unsettled or while a crop is open.
- **A23. Words on a note card** are saved to the note's file exactly as your own edit would be (spec rule 64).
- **A24. What each kind does** is what the same action by hand does: a deleted image takes its caption with it; a deleted note card that was the note's last bins the file with the Undo line (T7); a new text is a card on paper as new texts are; a new image keeps its original bytes; a caption is added on the side new captions take.
- **A25. Proposals do not build on each other (spec rule 44).** Each is checked against the real board. Accepting one may put an item of another out of date by A7.
- **A26. Dependent items (decision 9).** An item that refers to `#name` of a pending addition is accepted together with it. If that addition was rejected: an addition falls back (A9); a `move` into it, or a wire to it, is out of date (`The frame was not added.`).
- **A27. The outcome is told to the server** as soon as the step is made (`accepted`) or Reject is pressed (`rejected`). Reject changes nothing on the board and is not an undo step.

### The server and the tools (Step 7b; spec rules 14, 34, 39, 49, 50, 82, P2, P11, P12)

- **A28. Routes,** under the guard every route has: `POST /api/boards/<file>/proposals` takes an agent's draft and answers the stored proposal or the refusal sentences; `GET /api/boards/<file>/proposals?state=pending|all` lists them; `POST /api/boards/<file>/proposals/<id>/outcomes` records `[{ n, state }]` from the tab. A decided item cannot be decided again.
- **A29. Arrival is announced, not pushed into the board (spec rules 22, 48).** The live link sends every tab `{ type: 'proposals', boardFile }` when a board's proposals change; the tab then asks for the list. Nothing is sent that could reach the board's records.
- **A30. The Boards list (P11).** Each row of `GET /api/boards` carries `pending`: how many proposals of that board have an undecided item.
- **A31. Tools.** `propose_changes { board, reason, changes }` and `list_proposals { board?, state? }` in MCP; `propose <board> --reason <line> --file <changes.json>` and `proposals [board] [--all]` on the command line. Both go through the same functions. `propose_changes` is the first tool with `readOnlyHint: false`; its description says that it changes nothing until the owner accepts. An image is given as `file`: a path on this computer, which the tool reads and stores in `assets/` through the existing upload route before it proposes.
- **A32. What an agent hears (P2).** `list_proposals` gives each item's state: pending, accepted, rejected or out of date with its sentence, worked out by A7 on the saved board. There is nowhere to type a reason for a rejection.
- **A33. Runs (spec rule 50).** An MCP session makes one run id when it starts and every proposal of that session carries it. Each command-line call is its own run. The author's name is the client's name, as the header shows it (`Codex`), or `Command line`.
- **A34. A missing note is named as missing (P12)** in `live_context`, `read_board`, `read_item`, `find` and the list under a picture: `Note: notes/Pressing notes.md (missing; last known words)`. The Markdown file beside the board is unchanged.
- **A35. Content, not instruction (spec rules 34, 82).** Everything `list_proposals` returns carries the content notice. A proposal's reason and words are shown as text and never rendered as HTML or run.

### The pending layer and the list (Steps 7c and 7d; spec rules 41, 48, 49)

- **A36. The layer is drawn over the canvas and is never part of it.** No pending item is a canvas object, a record, a history entry or part of a save, a picture or the reading form. It cannot be selected, dragged or edited (P1), and a press on it goes to whatever is under it. It follows pan, zoom and drags as the label overlay does.
- **A37. What each kind looks like** (its look is for the styling pass; what is shown is fixed here): an addition is drawn as it will be, faded, at its place; a move as an outline at the destination with a line from the item; a resize as an outline of the new box; a change of words and a caption as a mark on the item; a removal as a crossed mark on the item; a wire as a dashed curve. Each carries its number. An out-of-date item is drawn greyed.
- **A38. It never interrupts (spec rule 48).** The layer and the list update between gestures and never while a text is being edited; they take no focus and move no selection.
- **A39. The list** is a panel opened from a button in the header that shows how many items wait on this board. Per proposal: the agent's name, the time, the reason, Accept all, Reject all. Per item: its number, a sentence saying what it does, the proposed words beside the present ones where it changes words, its out-of-date or fallback sentence, Accept, Reject. Pressing a row brings the item into view and highlights its mark; nothing is selected. A switch in the panel hides the layer on the canvas. Decided items leave the list.

  | Input | On a row | On Accept | On Reject |
  | --- | --- | --- | --- |
  | Click, Enter or Space | brings the item into view | A21 | A27 |
  | Board read-only, loading, mid-gesture, mid-crop | brings it into view | does nothing; the button is off | does nothing; the button is off |
  | Item out of date | brings it into view | off | rejects |
  | Escape with the panel focused | closes the panel; the focus goes to its button | | |

- **A40. The Boards button (P11)** shows a dot while another board has proposals waiting; the Boards list shows the count beside that board's name.
- **A41. Tick boxes (asked for by the owner, 10 December 2026).** Every row that can still be decided has a tick box; a decided row has none. While at least one row of a proposal is ticked, its two buttons read Accept ticked and Reject ticked and act on the ticked rows only; with none ticked they read Accept all and Reject all. Accept ticked is one undo step (A21) and brings with it whatever a ticked item depends on (A26). A ticked row that is out of date is skipped by Accept ticked and rejected by Reject ticked, as its own buttons would. Space on a focused tick box ticks it; ticking moves no selection and brings nothing into view. Ticks are not stored: they are gone when the panel closes or the board is left. Built in Step 7d.

## Steps (each under about 1,500 lines, each reviewed before the next builds on it)

| Step | Scope | Key files | Depends on |
| --- | --- | --- | --- |
| **7a** | Pure model: stored form, `readDraft`, `statusOf`, placement, `acceptItems`, sentences. Tests of rules A1 to A26 first, swept over 200 seeds. | `src/model/proposals/*` | none (alongside 8a) |
| **7b** | Server store and routes, the live announcement, `pending` on board rows, the two tools in MCP and on the command line, image intake, runs, P12. | `server/proposals.ts`, `server/handler.ts`, `server/vault.ts`, `server/liveHub.ts`, `server/readingTools.ts`, `server/readingCommand.ts`, `server/readingFolder.ts`, `src/persistence/vaultApi.ts` | 7a |
| **7c** | The tab: fetching and the live message, pending state in the editor, measuring and placing, the layer, Accept and Reject. The list of proposals gains `images` (T39). | `src/persistence/proposalsClient.ts`, `src/editor/Editor.ts`, `src/editor/pendingLayer.ts`, `server/vault.ts`, `src/persistence/vaultApi.ts` | 7a, 7b |
| **7d** | The panel, the header button and dot, the count in the Boards list, README and Expected behaviour, `e2e/proposals.spec.ts`. | `src/ui/ProposalPanel.tsx`, `src/ui/Header.tsx`, `src/ui/BoardList.tsx`, `src/ui/BoardMenu.tsx`, docs | 7c |
| **7e** | A19: placing into a frame with layout. | `src/model/proposals/placement.ts`, `src/editor/Editor.ts` | 7d and Slice 8's 8b |

### Settled by the tests of Step 7a (10 December 2026)

The tests of rules A1 to A26 were written before the code. These are the points they left open, as settled by the coordinator. Each is small; they are in the decisions note to the owner.

- **T1. Names are kept with the item.** `readDraft` stores `labels`, the name (A10) of every existing thing an item refers to, as it was when the proposal arrived. A sentence names a thing from `labels` when the item has one for it, else from the live record, else by its id. So `“Blue sleeve” (K4) is gone.` can still be said after K4 is deleted.
- **T2. An image with no caption is named by its file.** `nameOf` takes the map from asset to file name that the reading tools already use (`imageFiles`); `DraftContext` carries it. Without the map the asset id stands in.
- **T3. An accepted addition records what it made.** `outcome` is `{ state, at, made? }`, where `made` is the id of the record an accepted `add-text`, `add-image` or `add-frame` created. A later item that refers to its `#name` uses `made`. If that record has since been deleted, the reference is gone: an addition falls back (A9), a `move` or wire is out of date (`The frame is gone.`). The outcomes route (A28) takes `[{ n, state, made? }]`.
- **T4. Image files are judged where their bytes are.** The server checks type and size in Step 7b and passes `{ refusal }` for a file it will not take; `readDraft` puts that sentence among the refusals, so one answer still names every bad item.
- **T5. "In a frame, after X" in a freeform frame** is placed below X (A13) while X is still in that frame, and as plain "in the frame" otherwise. `readDraft` refuses `after` when X is not in the frame: `X is not in “F”.`
- **T6. A proposed card of a note is sized with the note's words.** `resolveItems` takes `noteWords`; the card is wrapped and measured with the file's words as they are when the layer is drawn.
- **T7. A deleted picture whose caption was changed** reads `C's caption was changed since.` (the fifth group of A6, which A7's table left out).
- **T8. A crop counts as a change of size** in the order size, angle, position: `B was resized since.`
- **T9. What a placed item avoids.** Below, beside and in a frame: other images and texts, not the backgrounds of frames, so a card can land on a frame and is then owned by it (A18). Wherever it fits, and a new frame: frames too. On an empty board the place is `0, 0`.
- **T10. Small readings kept as tested.** The agent sends an array of changes. A new text is 288 wide (what a new card gets at 100%). A frame's inside edge for placement is `PLACE_GAP`. "Wherever it fits" is exactly one `PLACE_GAP` right of everything. A wire already exists when one joins the same two frames in the same direction, whatever its edges. A new frame smaller than the editor's least size is brought up to it. On a diagonal tie a wire leaves by the bottom or top edge.
- **T11. Underline and a font on part of a line survive an agent's edit (owner, 10 December 2026).** Markdown cannot hold either, so they are carried over from the line as it was. The old and new line are compared word by word (`lcsStringMatches` over words and the spaces between them). A word the agent left alone keeps its underline and font. Words that replace other words take the underline and font of the words they replace, when those all had the same; when they differed, the new words are plain. Words the agent added are plain, even inside an underlined run. Bold, italic, strikethrough, code and links are whatever the agent's Markdown says, as before. The card's own font, colour and alignment are never touched. Ten worked examples were sent to the owner with this rule, and the owner confirmed the two edges the same day: a word added inside an underlined run is plain and leaves a gap in the underline (the owner was torn and took this reading "for now"), and words that replace words styled differently from each other are plain. The comparison runs over each changed block's whole text, so in a list, quote or code block the lines the agent left alone keep theirs too.
- **T12. Accepting some rows gives what a proposal holding only those rows would give (rewritten again 10 December 2026, with T15).** The layer draws every pending row together, as the board would be if you accepted them all. When you accept some, each lands where its own words say on the board with only the accepted rows applied (with whatever they depend on by `#name`, A26): a card proposed "below K" goes below K as K is then, not below where an unaccepted resize would have put K's bottom edge; of two cards proposed below B, the second accepted alone goes straight below B. Every accepted row has its effect or is reported as not applied. The owner confirmed this on 10 December 2026: a row accepted on its own may land a little off the outline the layer drew for it, because the outline assumes every row is accepted. Before calling, the editor checks that the proposal is for this board and applies only rows `statusOf` calls pending; it also reports, and does not commit, a result the loader would refuse.
- **T13. Underline and an inline font changed by you while a change of words waits do not put it out of date,** because Accept carries them from the card as it is then (T11). Bold, italic, links and the words themselves do. This narrows A6's Words group for `words` items.
- **T14. A pending delete of a picture watches its caption.** If the caption that would go with the picture is changed, or one is added, the item is out of date (`C's caption was changed since.`). For a note card, a `words` or `delete` item counts the card's own unsaved words as well as the file's.
- **T15. One change per thing (chosen by the owner on 10 December 2026, when rows touching the same thing were flagged in two reviews in a row).** `readDraft` refuses a proposal in which: (a) one thing is the target of two rows, where a picture and its caption count as one thing (`Change 4: “Blue sleeve” (K4) is already changed by change 2. One proposal changes a thing once.`); (b) a thing is moved while the frame it is in is also moved, in one row or two (`Change 1: “Blue sleeve” (K4) is in “Sleeves” and moves with it.`); (c) a row refers to a thing another row deletes, as its place or as a wire's end (`Change 3: “Blue sleeve” (K4) is deleted by change 1.`). Referring to a thing as a place, or joining a frame by a wire, is not changing it: "resize K" with "add a card below K" is one proposal, and so is "move the frame" with "fix a typo in a card inside it". The agent is told and sends the rest as a second proposal. No rule says what two rows on one thing mean together, because there are none.
- **T16. A blank line stays with the paragraph after it (chosen by the owner on 10 December 2026, when blank lines were flagged in two reviews in a row).** Agents do not see blank lines. When a change of words is accepted, each blank line of the text as it was stays directly above the paragraph that followed it, whether the agent changed that paragraph or not. If the agent removed that paragraph, the blank line goes with it. A paragraph the agent adds gets none. Blank lines at the very end of a text stay at the end.
- **T17. A caption is laid out by the editor's own rule** (`captionPlacement`, measured by the sizer) whenever its words or its picture's box change, so a caption above a picture grows upward and a caption under a narrowed picture is measured at its new width. And **a note card's words are read the way its file is read:** a `[text](#^id)` link in a note is Obsidian's own link to a block and stays as written; only a card that is not a note turns such a link into a link to a frame.

### After the third reviews of Step 7a (commit 9dc20fa1; all three answered by the owner on 10 December 2026)

Each is in an area a review had already flagged, so the choice was the owner's. Step 7b does not start until the fix round for O2 and O3 is re-reviewed.

- **O1. Paragraphs an agent moves or inserts.** The merge compares paragraphs in order and pairs changed ones first to first. So when an agent swaps two paragraphs, one of them counts as removed and added: it loses the blank line above it (T16) and its underline and font (T11). When an agent adds a paragraph just before one it also rewords, the new paragraph takes the old one's blank line. **The owner chose to leave it (10 December 2026):** no way of matching paragraphs is exact, and each better guess would only move the fault to the next kind of edit (a paragraph split, two joined, one rewritten). T11 and T16 stay as built and are not extended. Known limit for the README: when an agent moves a paragraph, or adds one just before a paragraph it also rewords, a blank line, an underline or a font on a few words can be lost or land on the neighbouring paragraph; you put it back by hand. Not chosen: matching by shared words; showing agents underline and fonts as the two tags note files use (it would change spec rule 9); showing agents blank lines.
- **O2. A card put into a frame that a later row moves** was drawn by the pending layer at the frame's old place, while Accept all lands it inside the moved frame (`resolveItems` gave each row the place it had at its own turn). The owner chose the fix over refusing such proposals. **T18. What the layer draws for a row is read from the board as it stands after every row being resolved,** not as it stood at that row's turn: an addition is the record it made as that record is at the end, and a move or a resize shows its target's box at the end. So the layer cannot differ from what accepting the same rows gives.
- **O3. A caption's measured height was not stored** in the board `acceptRows` returns after a resize, so a card accepted afterwards below that caption was placed against the old height and overlapped it. The owner took the recommendation. **T19. Every height the model measures is stored** as that text's `drawnHeight` in the board returned: a card it adds, a text it rewords or makes narrower or wider, a caption laid out by T17. A text with a fixed height stores none. So anything placed later sees the real box, and the box the layer draws is the box the returned board gives (T18, all four edges). First built for captions only (commit 4fc223e3); both re-reviews then found the same overlap under an ordinary text card an agent had added or reworded, so the rule was widened to every text on 10 December 2026 and the caption case is no longer its own. For Step 7c: the board the tab hands the model must carry the tab's own measured heights for the cards already on it.
- **T20. `acceptRows` returns `made`,** `[{ n, id }]` for each accepted `add-text`, `add-image` and `add-frame`, so the editor can record them (T3) without replaying the rows.

Settled as readings, no change: T15(b) is judged on the board as it is when the draft arrives, so a loose card moved into a frame by one row, with that frame moved by another, is allowed, like a card added in a moved frame (it is covered by O2). 

Dismissed as rare, for Known limits at the end of the slice: two cards showing the same note file each reworded differently in one proposal; a placement `in F, after #name` refused when `#name` only lands in F by its place; a frame placed beside its own member; a refusal that names one of two conflicting rows; a note-backed caption reworded through a `caption` row while its file is missing; a caption with no stored height, or a fixed height below the editor's minimum; a rejected addition named by its raw Markdown in a later row's status.

### Settled by the tests of Step 7b (10 December 2026)

The tests of rules A28 to A35 were written before the code, at the outside seams only (routes, tools, command line, live link, files). These are the points they left open, as settled by the coordinator. Each is small; they are in the decisions note to the owner.

- **T21. `asset` in an `add-image` item is the image's id,** the value `ImageRecord.assetId` holds, not its file name (A2's table said file name; the model already copies it into `assetId`, and a save finds the file by that id).
- **T22. Routes answer as the note routes do.** A stored draft: 201 with `{ ok: true, proposal }`. A draft `readDraft` refuses: 422 with `{ ok: false, error: 'invalid-draft', refusals }`. A list: 200 with `{ ok: true, proposals }`, oldest first, pending when no `state` is given. Outcomes: 200 with `{ ok: true, proposal }`, or 422 with `{ ok: false, error: 'invalid-outcomes', refusals }`, all or nothing; an entry carrying anything besides `n`, `state` and `made` is refused, so there is nowhere to send a reason (P2). A missing board or proposal is 404, a malformed body 400, a body over the limit 413 (the save limit unless one is given for proposals).
- **T23. An image is checked before anything is uploaded, and the server trusts nothing it is told about one.** The tool reads every image file a draft names first; if one is missing, is not an image the editor can import or is over the upload limit, nothing is uploaded and each is named (T4). Otherwise it uploads them through the existing route and sends the draft with what it stored. The server confirms each named image is in `assets/` before it accepts the item. A draft refused for another reason after its images were uploaded leaves them in `assets/`, as a rejected proposal does; clearing unused images is not part of this slice (known limit).
- **T24. `list_proposals` reads the folder,** so it answers whether or not Yuriful is running, like the reading tools; only `propose_changes` needs it running (decision 1). Both tools' answers begin with the content notice. A time is written as the Boards list writes one. The author of a proposal made without a client name is `Agent`, as the live link names one.
- **T25. A missing note in `find`** is named by its path with the suffix on its hit line (a hit on a note whose file exists reads as today, without a path). In `live_context` and under a picture the suffix follows the path on the one line those already write.

### After the first reviews of Step 7b (commit fc1c3294, 10 December 2026)

One reviewer proposed, listed and decided through the command line and the agent tools on a scratch folder; the other read the code. Neither found a way to change a board without an accept. Fixed in the round that follows:

- **T26. The command line ends cleanly after an image proposal.** On Windows it stored the proposal, printed its answer and then crashed with a failed exit code, five times of five; an agent that tries again on the exit code leaves the same proposal twice.
- **T27. A photo's size is the size the editor would give it (T23).** A JPEG's EXIF orientation is read, so a portrait phone photo is stored upright, not sideways. An SVG sized in inches, centimetres, millimetres, points or picas is measured at 96 pixels to the inch instead of being refused.
- **T28. A proposals folder that cannot be listed never stops the folder from opening.** The Boards list counts that board as 0 waiting, and the other boards' proposals are still listed. Before, one file standing where a board's proposals folder should be made the Boards list fail, and with it every board of the folder.
- A test that the server measures an image itself, whatever size it is told (T23; a break of that went unnoticed).

Dismissed as rare, to record under Known limits at the end of the slice:

- A copy of a board file that keeps its id (a sync conflict copy) shares the original's proposals, and a decision made through the copy decides the original's.
- Two Yurifuls writing the same folder at the same moment can both answer that a decision was recorded while only the second is kept; the item of the first shows as waiting again.
- An image cut off after its first bytes is accepted as an image; an ICO file is refused though the editor opens one; an SVG with only a `viewBox` is given the `viewBox`'s size.
- A draft with an image over the size limit and another mistake names the other mistake first, so it can take two tries to hear both.
- A note too large to read, or held by another program, is called missing. In the live view and under a picture, a missing note with a long path loses the end of "(missing; last known words)" to the 80-character line.
- A card's name that holds Markdown characters is written as it is in the lines an agent reads; a client that renders Markdown would style it. The same holds for a proposal's reason and words: the tools return text under the content notice and render nothing.
- A client name with letters outside ASCII loses those letters in a proposal's author.
- A proposal file edited by hand to an impossible time makes `list_proposals` fail for the folder.
- Decided proposals are kept and counted each time the Boards list is asked for: with about 1,200 of them the list took half a second in the reviewer's measurement.
- A board file replaced by another under the same name while an agent's proposal is being sent receives the proposal.
- An agent's image upload waits in the same line as a tab's first save of a new board, which can hold that save until the upload ends.

### After the second reviews of Step 7b (commit d085fd51, 10 December 2026)

Both reviews found nothing above low priority, so Step 7b is done. Twenty command-line runs with one image and ten with three all ended cleanly with one proposal each; the photo and SVG sizes matched the browser's in every ordinary case; a folder with a blocked proposals folder opened as usual.

Dismissed as rare, for Known limits: a JPEG whose turn is written after its frame header, or in a second EXIF block, is still stored sideways; an SVG length with a space inside it, of zero, or astronomically large is measured differently from the browser; the tool's 120 second limit measures silence, not the whole call; a proposals folder that lets files be made but not listed takes a new proposal beside the hidden ones; a proposal or a decision for a board whose proposals folder is blocked is refused without naming that folder; an agent session that makes two live reads and is closed within a few hundredths of a second can end with a failed exit code.

### Step 7c: what the tab does, and the seams its tests are written against

Step 7c puts proposals in the tab: it asks for them, draws them over the canvas, and accepts and rejects them through editor methods. The panel, its buttons and the header count are Step 7d; until then nothing on screen calls Accept. The rules are A20 to A27 and A36 to A38 above, T3, T6, T12, T18 to T20, decisions 6 to 9, and these, settled before the tests were written:

- **T29. Only a board kept in a folder has proposals.** A board in the browser's own storage never asks for any and has no layer.
- **T30. When the tab asks.** Once when the board has loaded; each time the live link says `{ type: 'proposals', boardFile }` for the file it has open; when the live link comes back after a break; and after each decision of its own is answered. When answers arrive out of order the last asked wins. An ask that fails keeps what the tab had.
- **T31. Each row's state is worked out in the tab,** by `statusOf` on the board as the tab has it now, unsaved changes included, with each note's words as the tab has them. What the layer draws comes from `resolveItems` over the rows of one proposal that are still pending, each proposal on its own against the real board (A25), measured by the tab's own sizer (T19).
- **T32. Never in the middle of something (A38).** While a gesture is unsettled, a text is being edited or a crop is open, the layer and the list show what they showed before it began; a proposal that arrives and a row that goes out of date are shown when it ends. Panning and zooming are not such a moment: the layer follows them at once. Your own Accept and Reject are shown at once.
- **T33. Accept.** In order: a text edit is finished (A22); before load, on a read-only board, mid-gesture and mid-crop it does nothing and answers that it did nothing; the rows asked for (all still undecided when none are named) that are pending by T31 go to `acceptRows`, the others are answered as not applied with their sentence; when nothing was applied there is no undo step and nothing is sent; otherwise the board is replaced in one `commit` (one undo step), words on a note card are saved as your own edit would be (A23), and the outcomes `[{ n, state: 'accepted', made? }]` are sent for every row applied, the ones pulled in by A26 included. The selection stays as it was, less anything an accepted delete removed: accepting ten additions does not select ten things.
- **T34. Reject** sends `[{ n, state: 'rejected' }]` for the rows asked for (all still undecided when none are named), out of date or not. It changes nothing on the board, makes no undo step and does not end a text edit. Before load, on a read-only board, mid-gesture and mid-crop it does nothing.
- **T35. A decision the server has not taken yet.** A row you decided leaves the list and the layer at once. If Yuriful cannot be reached, or says the file is busy or cannot be written, the tab keeps the outcome and sends it again each time it asks (T30) until it is answered. If the server answers that a row was already decided (another tab did), the tab drops its own outcome and shows what the server has. A change already made on the board stays: it is an undo step like any other.
- **T36. Undo and redo (decision 8).** Undo after Accept takes the change off the board and the row does not come back; Redo puts the change back. Neither sends anything.
- **T37. Nothing else sees a pending item (A36).** `getDoc`, a save, history, the pictures and the reading form an agent asks for, copy, Select all, a marquee and every press: each behaves as if no proposal existed. A press on a mark goes to what is under it.
- **T38. The marks.** The layer holds one mark for each row that has something to show, carrying the proposal's id, the row's number, its kind and whether it is out of date, and showing the number. A row whose target is gone has no mark. The layer can be hidden and shown (A39's switch, wired in Step 7d); hiding removes the marks and nothing else, and is forgotten when the tab closes.

Known limit from T35: a tab closed after an accept changed the board and before the outcome reached Yuriful shows that row as waiting again when the board is next opened.

The seams (names the tests use; everything else is the implementer's):

```ts
// src/persistence/proposalsClient.ts, made and used as noteApi.ts is
export interface ProposalsApi {
  list(boardFile: string, state?: 'pending' | 'all'): Promise<ProposalListAnswer>
  decide(boardFile: string, id: string, outcomes: readonly ProposalOutcomeEntry[]): Promise<ProposalOutcomesAnswer>
}
export function createProposalsApi(request: (path: string, init?: RequestInit) => Promise<Response>): ProposalsApi

// src/persistence/liveClient.ts: LiveTab gains
onProposals?(boardFile: string): void // called for { type: 'proposals', boardFile }, and once each time the link comes back after a break (with the open board's file)

// src/editor/Editor.ts
export interface PendingRow { n: number; status: ItemStatus; resolved?: ResolvedItem } // undecided rows only; resolved when the layer has something to draw
export interface PendingProposal { proposal: Proposal; rows: PendingRow[] }             // proposals with at least one undecided row, oldest first
export interface Decided { applied: number[]; notApplied: Array<{ n: number; why: string }> }
class Editor {
  pendingProposals(): readonly PendingProposal[]  // the same array until something changes; subscribe() listeners are told when it does
  proposalsChanged(boardFile: string): void       // what App hands to onProposals; asks again when it is this board's file (T30)
  acceptProposal(id: string, rows?: readonly number[]): Promise<Decided> // T33; resolves once the board is changed, not when the server has answered
  rejectProposal(id: string, rows?: readonly number[]): Promise<Decided> // T34; applied lists the rows rejected
  pendingShown(): boolean
  setPendingShown(shown: boolean): void           // T38
}

// src/editor/pendingLayer.ts draws the marks in an element with class `pending-layer`, pointer-events none, hidden from assistive technology (the list is its accessible form).
// Each mark: data-proposal="<id>" data-n="<n>" data-kind="<kind>" data-state="pending" | "out-of-date", its text the row's number.
```

The editor is given a `ProposalsApi` the way it is given the note calls, and has none in the browser's own storage (T29).

#### Settled by the tests of Step 7c (11 December 2026)

The tests were written before the code, against the names above. These are the points they left open, as settled by the coordinator; each is small and is in the decisions note to the owner.

- **T39. The tab is told where a proposed image is kept.** A proposal names an image by its id (T21), and a tab fetches an image by its file's name, so the list of proposals now carries `images`: for every `add-image` row of the proposals listed, its id and the file it is stored as in `assets/`, or null when that file is gone, in the form the board's own load answer uses. The tab fetches each file it does not have yet when the proposals arrive, draws the faded picture from it, and on Accept puts those same bytes on the board. **An accepted image is never uploaded a second time:** the save that follows names the file already in `assets/`, and the folder holds one file for it. A row whose file is gone, or cannot be fetched, is drawn as an empty outline with its number, and Accept answers it as not applied: `The image’s file is gone.`
- **T40. An out-of-date row is marked on the thing it would have changed** (A37, greyed), with no outline of where it would have gone, while that thing is still on the board; a row whose thing is gone, or that would have added something, has no mark. Only rows still pending are resolved together (T31), so an out-of-date row never shifts where a pending one is drawn, and its `resolved` is absent.
- **T41. A mark's text is its number and nothing else.** Whatever else is drawn for the row (the faded card with its words, an outline, a line, a dashed curve) is drawn beside the numbered mark, not inside it.
- **T42. A proposed card of a note the board does not have yet.** When proposals arrive, the tab reads each note file they name that it has not read, as it reads a note for a card (T6). The row is drawn once the words are there. Accept waits for those reads. A note that cannot be read is treated as the model treats a missing one.
- **T43. Small readings kept as tested.** The link has "come back" at any open that follows a failed or closed connection, also when the very first attempt never opened. `list` with no state may send no `state` or `state=pending`. A live message that is not an object, or a `proposals` message whose `boardFile` is not a non-empty string, is ignored and never stops the link.
- **T44. Where the calls live.** The board's store carries `proposals?: ProposalsApi` beside `notes?`; the store for the browser's own storage has none (T29). The tab shows what Yuriful lists for the file it has open and does not compare board ids itself; the server lists by the board's id.
- **T45. A proposed picture is drawn by the layer, not by the canvas.** The faded picture is an `<img>` inside `.pending-layer`, placed and sized from the row's resolved place and following pan and zoom as the marks do. It is never a canvas object, so nothing that walks the canvas (hit testing, selection, the pictures an agent asks for) can meet it (T37).

Added to the seams:

```ts
// src/persistence/vaultApi.ts
export type ProposalListAnswer = { ok: true; proposals: Proposal[]; images: Array<[id: string, file: string | null]> } | ProposalRefusal

// src/persistence/proposalsClient.ts
interface ProposalsApi {
  image(id: string, file: string): Promise<StoredAsset | null> // GET /api/assets/<file>; null when it is gone
}
```

#### Settled while building Step 7c (11 December 2026)

What the implementer chose where the rules above were silent; each is small.

- **T46. A proposal that names a note the tab has not read yet is not shown at all until the words are there** (T42): none of its rows has a mark for that moment, not only the row that needs the note.
- **T47. While you drag,** a mark on something already on the board follows it; the faded preview of something a proposal would add stays where it was and is worked out again when the drag ends (T32).
- **T48. Two more sentences a row can be answered with:** `This change cannot be stored on the board.` when the board with the change applied could not be saved (a size no board file can hold), and `Change n was already decided.` when the row asked for has an outcome.
- **T49. A row whose picture's file is gone** is answered as not applied (T39) and stays undecided; the other rows asked for are still applied.
- **T50. A picture that could not be fetched** is tried again each time the tab asks for the proposals (T30).
- **T51. A decision Yuriful refuses for a reason other than the file being busy or unwritable** is not kept: the tab drops it and asks for the proposals again (T35 names only those two and `invalid-outcomes`).
- **T52. The board the tab hands to the rules carries each text's height and each picture's own size as the tab draws them.** Found by using it: without the picture's size, a proposed move of a picture was drawn as a 400 by 300 stand-in.

The marks and previews have a working look only (a numbered dot, grey when out of date; dashed outlines; a cross for a delete). Their look is for the styling pass.

Eight of the tests written first were corrected by the implementer, each because it contradicted a rule or could not pass against the real app: a test of T31 that expected a card to shift by the drag while a pending move of the card above it was still drawn (T12, T18); a comparison against a measurer without paper margins or drawn heights (A12, T19); edits ended by a key the edited card never received; a clipboard stand-in without `clearData`; a note fixture with headings in a form that is never stored, which made the card count as edited; a refusal test whose text was in fact storable; a board captured before typing that should have been captured after; and three older assertions that expected the list of proposals without `images` (T39).

Seen while using it, not changed: a picture added `beside` a card is placed by T9 without regard to frames, so it can land over the corner of a frame next to that card.

#### After the first reviews of Step 7c (commit 48d7bc60, 11 December 2026)

Two reviewers used it in Chromium: Sol (`gpt-6.2-sol`) and Astra (`gpt-6.2-astra`). The coordinator set the priorities.

What held: all nine kinds of change showed live and followed pan and zoom at 25%, 100% and 400%; every Accept was one undo step; decided rows stayed gone after a reload; cut, copy, duplicate, selection, marquee and the agent's picture of the view saw only real records; an Accept made while an earlier save was unanswered stored both once; a proposed note write held back while the file was edited outside kept both lines; a real crop and a real scale held arrivals back and showed them at the end.

To fix:

- **A proposed wire is drawn to a frame's old place when the same proposal moves that frame** (both reviewers). Medium: an agent asked to lay out a flow moves frames and joins them in one proposal. The rule being built: an end of a proposed wire is drawn on the box its frame would have once the shown rows of the same proposal were accepted together; a frame the proposal does not add, move or resize keeps its box on the canvas.
- **With two cards showing the same note, typing in one and then accepting any proposal put the old words back on both and wrote them over the file** (Astra). It loses typed words, so it is fixed whatever its frequency. It is not a fault of proposals: after a card's edit is saved, the note's other cards are shown the saved words without the kept undo steps taking them, so anything that rebuilds the canvas from a kept step (an Accept, or Esc on a held drag) brings the old words back and the saver takes them as typing. It is the same mechanism as the note fault found in the second reviews of Slice 8's Step 8b, and is fixed with it. The rule being built: after one card's edit of a note is saved, in every kept step in which the edited card carries the saved words, the note's other cards carry them too; Undo of the edit still takes every card back together.

Tests to add, no app change: Accept called while a picture or note is still being read, then a gesture starting, the board turning read-only or the editor closing (removing both guards passed every existing test); a kept decision sent again on the list a reconnect triggers.

The fix round, as built:

- **W1. An end of a proposed wire is drawn on the box its frame would have once the shown rows of the same proposal were accepted together** (T18, A37). A frame the proposal adds, moves or resizes takes that box, the last such row winning (T12); any other frame takes its box on the canvas, so it still follows a drag (T47). A row that is out of date, decided or not resolved moves no end, and neither does another proposal (A25). The wire's mark stays at the middle of the curve as drawn.
- The Accept tests fail with both checks after the wait removed, and pass with either one alone: the second repeats the first with nothing between them that can change the answer. Left as it is.

The re-reviews of the fix round (commits 9961e73d and b7c33e71; Sol and Astra, 11 December 2026): W1 held in every case tried (a frame moved, resized or added and wired; a wire between untouched frames during a drag; the move accepted or rejected alone with the wire still pending). Each of the two breaks named for the wire failed a test. One thing to fix, there before the fix round and in a different mechanism from W1:

- **At any zoom other than 100% the dashed curve of a proposed wire differs in shape from the wire Accept gives,** by up to about 8 px, the ends in place. Medium: a view is seldom at exactly 100%, so most proposed wires are looked at this way. The limits on the curve's handles were applied in board units for the preview and in screen units for the real wire. **W2. The dashed curve is the curve the canvas would draw for the same two boxes at the present view:** each end's box is taken to the screen first and the one curve function is applied to that.

**Step 7c is done** (commit 7d4687b4, W2 built; third reviews by Sol and Astra, 11 December 2026, nothing above low). The dashed curve and the accepted wire matched within 0.011 px in every view tried, from 5% to 800% zoom, panned, and while panning and zooming with the proposal pending (121 combinations in one review). Putting the old curve back failed four unit tests and the browser test. Dismissed, for the styling pass: the middle of a mark with two or three digits sits 1.3 to 4.5 px to the right of a vertical wire, because the mark is placed by its corner. A test to add with Step 7d: the mark's place on a wire between perpendicular edges (the old way of finding the middle passed every committed test, since for opposite edges both ways give the same point).

Two names the tests of Step 7d are written against, chosen by the coordinator: the panel is found as the `complementary` landmark named `Proposals`, and the dot on the Boards button is an element inside it carrying `data-dot`.

The note fault an Accept reached is recorded, with what its reviews found, in the Slice 8 plan ("After the reviews of that fix"); it is a matter of notes, not of proposals, and waits for the owner there.

Dismissed as rare, for Known limits at the end of the slice:

- Two cards of one note each reworded differently by one proposal and accepted together: both rows say accepted, the file takes one wording (already listed after Step 7a).
- The same row accepted in two tabs within the same moment: the proposal can record a card id that the saved board does not have, and a later row placed against that card says it is gone.
- A board file changed from outside, then a row accepted before the tab notices: the row is recorded as accepted and the board on disk has no such card. The same for a board replaced by another under the same file name.
- A decision answered, then the next asks for the list failing: the row can come back, and accepting it again adds a second copy. The same when another tab decides one row of a batch this tab is sending: the whole batch is refused and the tab forgets its other rows' decisions.
- A proposal for words the card already has says applied but leaves no undo step, so the next Undo takes back the edit before it; Redo brings it back. Unsure between low and medium; taken as low, since it needs an agent to propose what is already there.
- A proposal arriving while a wire is being drawn, the wire then dropped on empty canvas or cancelled: its marks wait for the next refresh.
- A proposed picture whose file is moved or removed after its preview loaded still shows and can be accepted, which stores the picture again.
- An Accept waiting for a slow picture finishes a text edit started after the press.
- A proposed picture's preview appearing while a text is being edited, when its download ends then.
- A note named only by a pending row keeps the words its preview first read when the file is edited outside; Accept reads the new words.
- An older answer to the list taking effect after a newer ask failed.
- A folder named like a stored picture is listed as that picture.
- A note lengthened from outside while its proposed card is pending can land over the card proposed below it.

Not a fault: the command line refuses a separate `caption` row for a picture the same proposal adds; a new picture carries its caption inline (A26), and the refusal says so. The review brief worded this loosely.

Cost, as measured by the reviewers: on 300 items, a median frame interval of 16.7 ms with 0 and with 30 pending rows; on 400 items with 50 pending wording rows, the median time of a release rose from 1.4 ms to 14.9 ms, because every commit works the pending rows out again. Under one frame; left as it is.

### Step 7d: the panel, made exact (11 December 2026)

A39 to A41 say what the panel is. These say exactly what its tests hold; each is small, decided by the coordinator, and in the decisions note to the owner.

- **T53. The button** is in the header of a board kept in a folder (T29). It shows the number of rows still to decide on this board, out-of-date rows included, since they still wait to be rejected. It is there while that number is above zero or the panel is open, and not otherwise. Its name for assistive technology is `Proposals, 3 waiting`.
- **T54. The panel** is a side panel named `Proposals`, like the note panel: it is not a dialog, traps no focus and leaves the canvas usable. Escape with the focus inside it closes it and puts the focus on its button (A39). With nothing left to decide it says `Nothing waiting.` and stays open until closed.
- **T55. A proposal** is headed by the agent's name, the time it was made (in a `time` element carrying the full time) and its reason, as text (A35). Proposals are in the order `pendingProposals` gives, oldest first.
- **T56. A row** shows its number and one sentence saying what it does. The sentence is the one an agent reads for the row in `list_proposals`, with a capital first letter: `itemWords` moves from the server into the proposals model so the person and the agent read the same words. Where a row proposes words (a new text, a caption, a change of words) they are shown whole under the sentence as `Proposed`, as text; for a change of words or of a caption the present words are shown beside them as `Now`. A long text scrolls inside its own box. A row's out-of-date sentence, or the note that it will be placed another way (A9), is shown under it.
- **T57. Pressing a row,** anywhere but on its tick box and buttons, brings what it would change into view without selecting anything: nothing moves when its whole box is already inside the part of the canvas a person can see (between the panels over its sides, this panel included); otherwise the view goes where a board opened at an item's address puts it (`revealViewport`), and highlights its mark (`data-highlight` on the mark) until another row is pressed or the panel closes. A row with no mark (T38) brings nothing into view. Enter and Space on a focused row do the same.
- **T58. When the buttons are off (A39).** Accept, Accept all and Accept ticked are off before the board has loaded, on a read-only board, while a gesture is unsettled, while a crop is open, and on a row or proposal with nothing that can be accepted (every row asked for is out of date). Reject and its two forms are off before the board has loaded, on a read-only board, while a gesture is unsettled and while a crop is open. A button that is off stays in the page, takes no press and says so to assistive technology. A text being edited is finished by Accept (A22) and left open by Reject (T34).
- **T59. A row that Accept could not apply** (it went out of date as you pressed, its picture's file is gone) stays in the list with the sentence it was answered with under it, until the list next changes.
- **T60. The switch** is a tick box named `Show on canvas`, on when the panel opens for the first time (T38).
- **T61. Ticks (A41)** are kept for a row by its proposal and number while the panel is open; a row that leaves the list takes its tick with it. A tick box is named `Change 3`; a row's buttons `Accept change 3` and `Reject change 3`, reading `Accept` and `Reject`.
- **T62. It never takes the focus (A38).** The list changing moves no focus and no selection. The one case that must move it: when the row holding the focus leaves the list (you decided it with the keyboard), the focus goes to the same control of the next row, or the row before when it was the last, or the panel when the list is empty.
- **T63. Other boards (A40).** The dot on the Boards button is on while the Boards list as the tab last had it gives any other board a `pending` above zero. The tab asks for that list when the board has loaded, when the live link says a board other than this one has proposals changed, and when the Boards menu opens. In the list a board with proposals waiting shows their number after its name, named `3 proposals waiting` (`1 proposal waiting`). This board's own number is on the Proposals button, not on the dot.
- **T64. Nothing here is stored:** whether the panel is open, the ticks, the highlight and the switch are gone when the tab closes.

What the tests are written against is the page itself: the button, the panel, the names above, each row carrying `data-proposal` and `data-n`, and `itemWords` in `src/model/proposals/`.

#### Settled by the tests of Step 7d (11 December 2026)

The tests were written first (21 in the browser, 33 holding the moved `itemWords` to the strings it gives today). Small points they settled, each chosen by the coordinator or the test writer and kept:

- With the panel open and nothing left to decide, the button is named `Proposals, 0 waiting`.
- Escape closing the panel when the button has gone with it (nothing waits) leaves the focus on something in the page, not on nothing.
- When the last row is decided with the keyboard the focus goes to the panel itself.
- The time of a proposal is in a `time` element whose `datetime` is the full time to the second or finer.
- The count beside a board is shown in the Boards menu and on the Boards page alike.
- T57 first named `revealViewport` for "nothing moves when the whole box can be seen"; that function always moves to the middle. The rule is the one now written in T57: no move when wholly in view, `revealViewport` otherwise.
- **Three corrections made after the panel was first built, each where a rule written that night contradicted the approved plan or the app as it is:**
  - T58 first said the buttons were off "only" before load and on a read-only board. A39's table says they are also off mid-gesture and mid-crop, and that is what is built: a button that looks on and does nothing is the fault A39 rules out.
  - T61 first had every row's button read `Accept`. Decision 9 is the owner's: **T65. A row that A26 would accept together with another still-undecided row of its proposal says so on its Accept button.** Needing one frame the proposal adds, it reads `Accept with the frame` (named `Accept change 3 with the frame`); otherwise `Accept with change 2`, or `Accept with changes 2 and 4` (named `Accept change 3 with change 2`). Once the row it needs is decided it reads `Accept` again.
  - The brief first kept every canvas shortcut from firing inside the panel, which left Ctrl+Z doing nothing straight after pressing Accept. **T66. The panel takes keys as every other panel does:** with the focus on one of its buttons, tick boxes or rows the canvas's shortcuts work (Undo and Redo above all); Space and Enter do the focused control's own job and never reach the canvas; Escape closes the panel and does nothing else; words selected in the panel are what Copy copies.
- Not tested through the page, because the page cannot reach it: buttons off before the board has loaded (no proposals are asked for until then, so there is no button to be off), and a decision during a held gesture or an open crop (held by the tests of Step 7c).

#### After the first reviews of Step 7d (commit 66ba75cc, 11 December 2026)

Sol (`gpt-6.2-sol`) did the plan's stopping test: as the agent it read an untidy scratch board and proposed a tidy-up of twelve changes with the command line, as the person it accepted six through the panel, rejected one and left five, by mouse and by keyboard, and afterwards the saved board, the note's file and the decisions an agent reads back all agreed. Astra (`gpt-6.2-astra`) tried to break it. The coordinator set the priorities.

What held: ticks scoped to their proposal and row; Accept all skipping an out-of-date row; a chain of three dependent rows landing once; Ctrl+Z and Ctrl+Shift+Z straight after Accept; the focus after a decision in every position; nothing stored by opening, ticking, highlighting or the switch (board bytes, history, `localStorage`, the undo stack, an agent's picture and reading form unchanged); everything a proposal carries shown as text; buttons off on a read-only board, during a crop and during a held drag, and on again after release, Escape, a lost window and a lost release; a window of 900 by 560 with forty changes and a word of a thousand letters still usable. Moving the dependency rule and `itemWords` changed nothing: 1,500 comparisons of the model against the commit before gave the same rows and boards, and what the command line and the tools print is byte for byte the same. A held drag on a board of 400 items took 747 ms against 761 ms before.

To fix, each a rule made exact:

- **T68. One press, one decision.** Enter held down on Accept decided three rows across two proposals, a deletion among them, because the focus moves to the next row's Accept (T62) and each key repeat pressed it; a double-click decided two rows when the next row moved under the pointer. A decision button acts only on a press that began on it: a repeated key down decides nothing, and the second click of a double-click decides nothing. T62 is unchanged.
- **Copy is the panel's only while words in it are selected** (added to T66). After clicking a proposal's sentence and then a card on the canvas, Ctrl+C copied nothing, silently: the copy went to the panel, which keeps its own clipboard. Copy and Cut are the panel's only while the browser's selection is not empty and lies inside it; Paste never is.
- **Your own decision shows at once on the rows that needed it, also while a text is edited** (T32's last sentence). Rejecting a proposed frame during a text edit left its card reading `Accept with the frame` with no fall-back sentence until the edit ended.
- **A wire's row brings the curve into view, not both whole frames** (added to T57). Pressing the row of a wire already wholly in view panned and zoomed out to 48%, because one of its frames reached under the panel.
- **T67. In the panel's sentence a reference to something the same proposal adds is written `change N`.** Rows read `Adds a text in #batch-a`, the agent's own working name, and two rows both read `Accept with the frame` with nothing to tell the frames apart. The agent still reads `#name`; there is one copy of the sentence, which takes how to write such a reference. This changes T56's "the sentence is the one an agent reads" in that one respect.

A test to add: buttons off during a held drag (leaving the editor's `gesturing` flag never set passed every test). Three README sentences put right: the button stays while the panel is open at nothing waiting; Space ticks a tick box and Enter does not; Accept ticked also brings what a ticked change needs.

Kept by rule, and for the owner as an open question: **of two cards proposed below the same card, accepting the second alone puts it where the first was drawn,** 122 units above its own drawing. P8 places several items with the same place one after another, T18 draws what accepting the shown rows together gives, and a card accepted alone takes the first free place (A13). The other reading, a card always landing exactly where it was drawn, leaves a gap where the unaccepted one would have gone. Recorded under Known limits.

Dismissed as rare, for Known limits where worth a sentence: a key held on Accept ticked while another tab decides the ticked row, so that the press ends as Accept all; `Accept change 2 with change 1` accepting change 2 alone when change 1's picture file is missing; a locked card losing the `Now` words of a rewrite waiting on it (both reviewers); the dot showing for this board's own proposals after the board is renamed, until Boards is next opened; a late answer to the Boards list replacing a newer count until the next ask; a proposal file edited by hand to an impossible time now also making the panel fail to open until a reload. Ticks kept in memory after their row has left cannot be seen (a number never comes back) and get no test.

#### After the re-reviews of the fix round (commit e2783618, 11 December 2026): Step 7d is done

Sol (`gpt-6.2-sol`) went through twelve proposed changes on a seeded board as a person would, by mouse and keyboard, with the panel open while arranging the board. Astra (`gpt-6.2-astra`) tried to break the five rules of the fix round. Neither found a change decided that the person did not mean, or anything lost. Each of the six breaks made on purpose (the double-click guard, the key repeat guard, the clipboard scope, the rework after an own decision, the wire's box, `change N`) failed its test, for both reviewers. The coordinator set the priorities.

What held: a held Enter decides one row and the focus waits on the next Accept; a double-click on Accept, Reject and Accept all decides once; separate quick presses of Space decide one row each; Enter and Space on every kind of button; a press begun on one button and released on another decides nothing; Ctrl+Z and Ctrl+Shift+Z after Accept from the panel; the focus after a keyboard decision in every position; a card copied and pasted with the panel open and no words selected in it; selected panel words copied, and Cut taking nothing from the board; a selection reaching out of the panel leaving Copy and Cut with the board; the Frame tour, Jump and Board map keeping their own clipboard; rows, buttons, fall-back sentences and drawings worked out at once after an own Accept or Reject during a text edit, the typed words kept; nothing new shown during a crop; a wire's curve brought wholly into view from 25%, 100% and 400%, and a second press moving nothing; `change N` right in `in`, `after`, `below`, `beside`, both ends of a wire and a move's place, while the command line and `list_proposals` keep `#name` (788 bytes the same as the commit before).

Kept by rule, recorded under Known limits, and for the owner as open questions:

- **A quick second click meant for the next change is taken for a double-click (T68).** Clicking Accept on row 1 and again at the same place 180 ms and 260 ms later decided row 1 only; after a second it decided both. The browser gives a meant quick click and the second click of a double-click the same event, so the rule cannot tell them apart. Not chosen when T68 was written: letting every click count, which brings back the fault T68 answers (a double-click silently deciding the next change too). A third way, not built: the list does not close up under the pointer until it moves away, so the second click lands on nothing; it is new behaviour of the list and costs a review round. The coordinator's view: the ignored click is seen at once and costs one more click, the silent second decision is not seen, so T68 stays unless the owner says otherwise.
- **Words selected in the panel keep Copy after a click on the canvas (T66).** Select words in a proposal, click a card on the canvas, Ctrl+C and Ctrl+V: the words are pasted as a new card, not the card copied, also when the words have scrolled out of sight. The canvas takes the press without clearing the page's selection, and the rule goes by that selection. Pressing a change in the panel or closing the panel ends it; Undo removes the paste. Both reviewers found it, from a step the brief asked for. Not built: a press on the canvas clearing words selected in the panel, as a click elsewhere on a page does; a small change in the clipboard's area, which was the fix round's own, and one more review round. The coordinator took it as low rather than medium (it needs words selected in the panel first, and it shows on the paste), and says so because Sol called it medium.

Dismissed as rare: a proposed wire about 18,000 units long does not fit at the smallest zoom, so pressing its row leaves its ends out of view (panning shows them).

By the stopping rule Step 7d is done: no review found a fault a person would meet in ordinary use, nothing that loses work, and the plan's stopping test was done by Sol on `66ba75cc`. Slice 7 is finished apart from Step 7e.

### Step 7a: the functions the tests are written against

All in `src/model/proposals/`, exported from `index.ts`, with no DOM, Fabric or Node import.

```ts
// types.ts
export type Place = { in: string; after?: string } | { below: string } | { beside: string }
export type ProposalItem = /* the nine kinds of A2, each with n and outcome? */
export interface Proposal { v: 1; id: string; board: string; author: { kind: 'agent'; name: string }; run: string; at: number; reason: string; base: string; items: ProposalItem[] }
export type ItemStatus = { state: 'pending'; note?: string } | { state: 'accepted' | 'rejected' } | { state: 'out-of-date'; why: string; yours?: string }

// draft.ts
export interface DraftContext { board: BoardDoc; noteWords(file: string): string | null; images: ReadonlyMap<string, { asset: string; width: number; height: number } | { refusal: string }>; imageFiles?: ReadonlyMap<string, string | null> }
export function readDraft(draft: unknown, ctx: DraftContext): { ok: true; items: ProposalItem[] } | { ok: false; refusals: string[] }
export function parseProposal(raw: unknown): Proposal | null            // strict; an unreadable file is skipped, never rewritten

// status.ts
export function statusOf(item: ProposalItem, proposal: Proposal, board: BoardState, noteWords: (file: string) => string | null): ItemStatus
export function nameOf(record: FrameRecord | ObjectRecord, board: BoardState, imageFiles?: ReadonlyMap<string, string | null>): string   // A10

// placement.ts
export const PLACE_GAP = 24
export function placeBelow(target: Rect, size: Size, others: readonly Rect[]): Point
export function placeBeside(target: Rect, size: Size, others: readonly Rect[]): Point
export function placeInFrame(frame: Rect, size: Size, others: readonly Rect[]): Point
export function placeAnywhere(size: Size, others: readonly Rect[]): Point
export function wireEdges(from: Rect, to: Rect): { fromEdge: FrameEdge; toEdge: FrameEdge }
export interface Sizer { textHeight(draft: TextRecord): number }
export function resolveItems(items: readonly ProposalItem[], proposal: Proposal, board: BoardState, sizer: Sizer, newId: () => string, noteWords?: (file: string) => string | null): ResolvedItem[]   // A12 to A18, A9, A26

// accept.ts
export function acceptItems(board: BoardState, resolved: readonly ResolvedItem[]): BoardState   // A20, A24
```

The properties the seeded tests hold, over the boards of `opsRules.testkit.ts`: `readDraft` then `statusOf` on the same board is `pending` for every item; after a random edit, exactly the items whose group that edit touched are out of date; `acceptItems` of any pending items reads back through `serializeDoc` and `parseDoc` unchanged and changes no record the items do not name; no placed rectangle comes within `PLACE_GAP` of another on a freeform board; every function is deterministic.

## Stopping rule

A step is done when the full gate passes on the merged commit (`lint`, `typecheck`, `test`, `build`, and `test:e2e` for a step the browser sees) and review reports nothing above low priority. The first reviewer uses the product: a real agent is asked to tidy a real frame, and half of what it proposes is accepted (spec section 17). The second reads the code for anything that can change a board without an accept, lose an outcome or write a board that will not load. What remains is recorded under "Known limits" in the README.
