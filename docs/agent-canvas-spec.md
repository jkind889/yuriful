# Agent canvas: specification

**Status:** Direction agreed with the owner on 2 December 2026. Nothing is built. All ten owner decisions of section 15 were settled the same day; the options are kept there as the record of what was chosen and why. The judgement rules of section 16 still need their worked examples before each slice's brief. Spike 0 has run: its [findings](agent-canvas-spike-0-findings.md) changed rules 3, 24, 32 and 33 and opened one new decision, D11, settled the same day and written into rule 10. A second short spike, on reading and writing real Markdown, comes before Slice 5. **Base:** `origin/main` at `be1a8ee`.

**What this document is.** The spec for the whole direction: what Yuriful becomes, the rules that hold across it, and the order of the slices. It is not a slice plan. Each slice gets its own plan before its brief goes out, with the grid, the list of new surfaces and the worked examples that [the planning checklist](planning-checklist.md) asks for. A rule here is the authority for that plan; a slice plan may add rules and may not change these without the owner.

## 1. What changes for the person using Yuriful

Today a board lives inside one browser, and nothing outside that browser can see it. After this work:

- **Your boards live in a folder on disk** (a vault): boards, notes as plain Markdown files, and your original images. You can back it up, put it in Git, or open the notes in Obsidian.
- **Any agent you already use can read a board.** In T3 or a terminal you say "look at what I have selected" or "use the Hero frame as the direction for this page", and the agent reads the words, the structure and the pictures.
- **Agents suggest, you accept.** An agent's change to your board arrives as a proposal you can see on the canvas. Nothing on the board changes until you accept it, and accepting is one undo step.
- **An agent can answer with a board.** Research or a comparison arrives laid out as cards, frames and wires, on a new board of its own, in place of a wall of chat.
- **You can point.** Pin a note to a region of an image ("this spacing"), or leave a request on a frame ("find three more like these") for whichever agent connects next.
- **Images carry meaning.** Each image keeps a description, where it came from and its main colours, so that a text-only read of a reference board is not blind, and you can search for "the ones with warm light".
- **Capture from anywhere.** Once the vault is hosted, your phone or a claude.ai connector can drop an image, a link or a thought into an inbox.
- **A frame can keep a layout, if you ask.** Freeform stays the default. A frame switched to column, grid or masonry keeps its contents arranged as you add and remove things.

What stays exactly as it is: the freeform canvas, frames and what belongs to them, undo and redo, text editing, captions, wires, layers, locks and crop. Everything in [Expected behaviour](expected-behavior.md) holds unless section 3 names it.

## 2. Decisions the owner has made

1. **Yuriful's own format first.** Obsidian's `.canvas` format is not the source of truth. Notes and images are plain files that Obsidian and agents can read.
2. **Longer notes are individual `.md` files.**
3. **Server, vault and agent bridge come before styling work.**
4. **External agents first.** No built-in chat. The owner talks to agents in T3 and their own harnesses.
5. **Local now, hosting welcome later.** Nothing in the design may depend on staying local.
6. **The server is in charge:** the saved truth lives on the server, not in a browser tab.
7. **Proposals now, direct edits later.** An agent's change to a board the owner made or edited is a proposal. Direct edits come once the owner trusts the system.
8. **A new board made by an agent arrives directly,** because it touches nothing on a board the owner made.
9. **Frame layout is opt-in per frame.** Freeform is the default.
10. **In the vision:** readable images, capture from anywhere, the board as a brief for agents, agents answering on the canvas, and proposals as versions of a board.
11. **The four foundations of section 4 are built first.**

## 3. Settled rules this replaces

The owner approved breaking these for this direction. Each is replaced only from the slice named; until then it holds.

| Today's rule | Becomes | From |
| --- | --- | --- |
| Local-only: no server. The board lives in the browser's IndexedDB. | A Yuriful server on your machine owns a vault folder. Nothing leaves the machine until hosting. | Slice 2 |
| One board per browser profile and origin. | Many boards in one vault, with a board list. | Slice 3 |
| Markdown export is cut (document-cards plan, section 2). | Every board has a Markdown reading form, and notes are Markdown files. | Slices 4 and 5 |
| Out of scope: any backend, accounts, auth. | A backend from Slice 2. Sign-in only when hosted. | Slices 2 and 13 |
| Out of scope: mobile. | Capture from a phone. Editing on a phone stays out of scope. | Slice 12 |
| The view (pan and zoom) is saved in the board. | Each device remembers its own view of each board. | Slice 2 |

Not reopened: frame ownership, transforms, text rules, undo. Layout frames (section 9) add rules beside the frame rules; they change nothing about a freeform frame.

## 4. The four foundations

Every later idea depends on these, in any order. They are Slices 1 to 5.

### 4.1 Every change is a recorded operation

1. A change to a board is a list of **operations** on its records: add a record, remove a record, set named fields of a record, change the stacking order. Records are the frames, images, texts and wires the board already stores, each with its stable `id`.
2. Every list of operations carries **who made it** (you on a named device, a named agent, or Yuriful itself for an import), **when**, and **which version of the board it was made against**.
3. The editor keeps working as it does: gestures and commands produce a new scene, and undo keeps its snapshots. Operations are taken when the board saves, by comparing the last saved board with the one being saved; applying them to the first gives exactly the second. Both are new pure functions in `src/model/` (working names `diffScenes` and `applyOps`). They are not taken per undo step: typing, undo and redo all save without recording a history step (Spike 0, S1). The board's history is therefore recorded per save, and the board's title and appearance get an operation of their own.
4. Operations are validated by the rules the editor already has: nothing is applied that `parseDoc` would not read back.
5. The same operation format serves your saves, an agent's proposal, the board's history, and later direct agent edits and versions. There is one format, not one per feature.

### 4.2 Every item has a stable id and a text form

6. Every board can be read as Markdown: frames as headings in reading order, each frame's cards under it, loose items after, wires as "links to" lines, an image as its description, caption and file path. Every item ends with an anchor `^id` (Obsidian's block id form).
7. The reading form is the same whichever way it is fetched: a file in the vault, the command-line tool or an agent tool.
8. Reading changes nothing: no save, no history step, no selection change.
9. Words are never left out of the reading form. Formatting Markdown cannot hold (underline, a font on a range, colour, alignment) is left out of it.
10. Writing Markdown is the inverse of the conversion pasted Markdown already goes through (`markdownToBlocks`): for everything Markdown can express, converting a text out and back in gives the same blocks. **Replaced by decision D11, option A:** a board's reading form and every note file are real Markdown, meaning the CommonMark standard with the common additions for strikethrough and checklists, which is what Obsidian and agents write. Note files are read by a reader for that standard, separate from paste. Paste and the typing shortcuts keep their own grammar (`markdownToBlocks`) exactly as it is; Spike 0 (S3) showed it cannot hold ordinary Markdown such as bold and italic together, strikethrough, or a quote in a list item. For everything the text model can hold, writing a text as Markdown and reading it back gives the same blocks; a second short spike proves that, and rule 66, with the new reader before Slice 5.

### 4.3 Images carry meaning

11. An image file in the vault has a companion file with its description, its source (the page or file it came from, when known) and its main colours.
12. Your own description and an agent's are stored separately. An agent never overwrites yours.
13. The original bytes are never changed, as today.

### 4.4 One interface under everything

14. The server offers one set of actions. The app, the agent tools (MCP) and a command-line tool (`yuriful`) all go through it. An action that exists for one exists for all three, apart from live context (rule 31), which needs an open tab.
15. The vault root holds a short guide file that tells any agent how the vault is laid out and how to read it, so an agent with nothing but file access can still find its way.

## 5. The vault

```text
my-vault/
  AGENTS.md                  how to read this vault (written once, then yours to edit)
  boards/
    moodboard.board.json     the board: frames, items, wires, appearance
    moodboard.md             its reading form, rewritten on every save
  notes/                     your notes, freely nested .md files
  assets/
    hero-ref-3f2a.png        the original image
    hero-ref-3f2a.md         its description, source and colours
  inbox/                     captured things waiting to be placed
  .yuriful/
    history/                 the operation log of each board
    proposals/               pending, accepted and rejected proposals
    previews/                a saved picture of each frame
    cache/                   search index; can be deleted and rebuilt
```

16. Everything that matters is a file in the vault. Deleting `.yuriful/cache/` loses nothing.
17. A board file is written one record per line with a fixed key order, so that a Git diff shows the items that changed and nothing else.
18. A board's reading form (`moodboard.md`) opens with a line saying it is written by Yuriful and that changes to it are not read.
19. Image files are named from their original name plus a short id, so they are recognisable in a file browser and unique.
20. Only the server writes board files. A board file that something else changed is validated when the server notices: a valid one is taken as the board (a tab that has it open goes read-only with "changed outside Yuriful", as a stale tab does today); an invalid one opens read-only with the reason and is left exactly as found.

## 6. The server in charge: saving and loading

21. The server holds the saved truth. A tab loads a board from it and saves to it. Every save names the version it was made against and is refused if the stored board has moved on, exactly as the revision token works today.
22. While a board is open in a tab, that tab is the only thing that changes it. Proposals, inbox items, image descriptions and new boards arrive beside the board, never in it.
23. One device edits a board at a time. A second tab or device opens it read-only, with the reason, as today.
24. A save writes the board and the bytes of any new image together or not at all, and never writes a board that would not load again, as today. On Windows the board file cannot be replaced while another program has it open (Spike 0, S2): the save retries, and if the file stays held it reports busy through the existing save state and Retry, with nothing half written.
25. Loading fails closed, as today: a board that cannot be fully restored opens read-only and nothing stored is rewritten or removed.
26. If the server cannot be reached, the header says so, the board stays as it is in the tab, and saving resumes when the server is back (the existing save states and Retry).
27. On a local vault the server listens on this machine only and every request needs the vault's access token.
28. **Import.** The board in the browser's IndexedDB is imported into the vault once, as the first board. The IndexedDB data is left untouched.

**Record the old behaviour first.** Slice 2 replaces the IndexedDB store. Before it is built, the behaviour of `boardStore.ts` is recorded across the grid of every call (load, save, prune) against every stored state (nothing, current, stale, legacy row, newer version, unreadable, missing image bytes, storage busy). The existing `boardStore.test.ts`, `hydrate.test.ts` and `autosave.test.ts` run unchanged against both stores as the paired test. `parseDoc`, `serializeDoc`, the `BoardStore` interface, the autosave states and fail-closed loading are reused, not rewritten.

## 7. What agents can read

29. **Structure:** the list of boards; a board's outline; one frame or one item as Markdown; a note; an image's description, source and colours.
30. **Search:** by words, by image description, by frame, by kind of item. Later, by visual likeness (Slice 11).
31. **Live context**, from the open tab: what is selected and what part of the board is in view. With no tab open the answer says so; it never guesses.
32. **Pictures:** a frame, a set of items or the current view as an image, optionally with a short label on every item, so a model that sees the picture can name what it is pointing at. A label is a short code of two or three characters, unique on the board, and the text form shows the same code beside each item. The stored id stays the item's identity; full ids are too long to fit on a picture below about 2048 pixels (Spike 0, S5).
33. With no tab open, a picture comes from the frame pictures saved with the board, and says how old it is. A frame's picture is drawn after the save is written, never as part of it, and a frame whose photos are not ready to draw is drawn later, so that saving never freezes the page (Spike 0, S4). A picture may therefore be older than the board.
34. Everything an agent reads from the vault is content, not instruction (section 13).

### 7.1 What the owner settled for Slice 6 (8 December 2026)

**V1. The header names the agents that are connected** ("Codex connected") and pulses when one reads what you have selected or takes a picture. Not chosen: showing nothing; keeping live context off until you switch on sharing.

**V2. A "Show labels" switch draws the label codes of rule 32 on your canvas,** so you can type "move K4 beside B2" to an agent. Each code is stored with its item, so K4 stays K4 from one day to the next (the coordinator's choice, reported to the owner). Where a code sits on an item is drawn for the owner in the slice plan.

## 8. What agents can change

**Arrives directly** (it touches nothing on a board you made):

35. A new board (section 9).
36. On a board an agent made: a change to anything you have not touched, and anything new it adds (decision D6, option D). Anything you made or edited on that board is yours, and a change to it is a proposal under rule 39. Who touched an item is read from the operation log (rule 2); no separate flag is stored. Something you deleted is gone, so an agent may add the same content again as a new item.
37. An item added to the inbox.
38. An agent's description of an image (rule 12).

**Everything else is a proposal.**

39. Any change by an agent to a board you made or have edited is a proposal: a named list of operations with its author, the time, a one-line reason and the board version it was drafted against.
40. A proposal changes nothing: not the saved board, not undo history, not the save state.
41. A proposal is shown on the canvas as a pending layer: additions ghosted in place, edits marked on the card with before and after, moves outlined at the destination, removals marked on the item. A list beside the canvas names each pending proposal and its reason.
42. You accept or reject one item, several, or a whole proposal. Each accept action is one undo step, made in your tab. Like every command it finishes a text edit first, and it does nothing before the board has loaded, on a read-only board or while a gesture is unsettled.
43. **Out of date.** An item of a proposal is out of date when the thing it changes is gone, or when anything in the same group as what it changes no longer holds what the agent saw (decision D10, option C). The groups are: position, size and angle; a text's words and their formatting; the card's look (colour, font, alignment, paper). A typo fix survives a colour change; a move does not survive a resize. A removal is out of date if the item changed in any way. An out-of-date item cannot be accepted; it shows what changed since. The other items of the proposal can still be accepted. The slice plan lists every stored field under its group.
44. Proposals do not build on each other. Each is drafted against the real board. Accepting one may put an item of another out of date by rule 43.
45. An agent can propose only what you could do by hand, and an accepted item passes the same validation as your own changes. The first version allows ten kinds of change (decision D8, option C): add a text card, add an image, add a frame, add a wire, move items, resize an item, change a text's words, put items in a frame, delete an item, and add or change a caption.
46. An agent says where something goes in words: in a frame, below or beside an item, or wherever it fits. It never has to give coordinates. The position is worked out in your tab when the proposal is shown and fixed when you accept.
47. Which frame owns an accepted addition is decided by the existing ownership rule at the moment you accept, as if you had made the item there.
48. A proposal arriving never interrupts a drag or a text edit. The pending layer updates between gestures.
49. Pending proposals survive a reload and appear on any device. Accepted and rejected ones are kept in the board's history.
50. Everything an agent does in one session is grouped as a **run** with one id, so it can later be reviewed or taken back as a unit.

### 8.1 What the owner settled for Slice 7 (8 December 2026)

**P1. In the first version a proposed item is accepted or rejected as it stands.** To change a proposed text you accept it and then edit it, as a second undo step. Editing a pending card before accepting can be added later without breaking a stored proposal.

**P2. An agent hears each item's outcome when it asks: accepted, rejected or out of date.** Yuriful offers no field for typing a reason when you reject. The owner's objection to one was that it would make Yuriful feel like an agent harness; you say why in the window where you talk to the agent.

**Where a proposed item is put** (rule 46). Each went to the owner as drawings of every candidate, with the positions worked out by a small version of each rule ([the script that draws them](agent-canvas-placement-questions/make.cjs)). These hold on a freeform board or frame; in a frame with layout, "below B" and "beside B" mean next after B in the order.

**P3. "Below B" with the space free: B's width, left edges in line.** A text card is re-wrapped to B's width and a photo is scaled to it; the width the agent gave is not used. Not chosen: its own size at B's left edge; its own size centred under B.

**P4. "Below B" with something already there: the first free place going down.** It keeps to B's column and goes under whatever is in the way. Not chosen: overlapping what is there; the nearest free place in any direction.

**P5. "Beside B": to the right of B with the top edges in line, and further right until it is clear** when something is there. Not chosen: trying the left side, then below; overlapping what is there.

**P6. "In a frame" with no place given: the first gap it fits,** looking left to right and top to bottom. A frame with no room left keeps its height and the item runs past the bottom edge (section 9.1, F3). Not chosen: after the last item in reading order; always a new row at the bottom.

**P7. "Wherever it fits" with no frame or item named: to the right of everything on the board,** level with the board's top. The list of proposals takes you to it. Not chosen: the clear spot nearest the middle of your view; below everything.

**P8. Several items given the same place in one proposal are placed one after another,** each against the ones already placed, so three cards "below B" stack downward in the order given. Not chosen: a row under B.

**P9. What an out-of-date item shows** (rule 43; section 16, item 6). It went to the owner as this table on 8 December 2026, and no row was marked wrong.

| The agent proposed | Since then you | The item shows |
| --- | --- | --- |
| Move photo B into "Sleeves" | resized B | Out of date: "B was resized since." Accept is off. |
| Fix a typo in "Pressing notes" | changed the card's colour | Still fine; you can accept. |
| Fix a typo in "Pressing notes" | edited the same text | Out of date, with your words now beside the words it proposed. |
| Delete photo C | moved C | Out of date: "C was moved since." |
| Move photo B | deleted B | Out of date: "B is gone." |
| Add a card below B | moved B | Still fine; drawn below B's new place. |
| Put A and B into "Sleeves" | deleted "Sleeves" | Out of date: "The frame is gone." |
| Add a caption to B | wrote a caption on B yourself | Out of date, with your caption beside the proposed one. |

**P10. A card proposed "below B" or "beside B" can still be accepted after you delete B.** It falls back to "wherever it fits" (P7) and carries a line saying B is gone, so you see where it will land before you accept. Not chosen: out of date. The coordinator reads the same for a card proposed "in Sleeves" once that frame is gone; a change to B itself, or putting existing items into a frame that is gone, stays out of date as rule 43 and the table say.

**P11. A proposal waiting on a board that is not open shows in two places:** a count on that board's row in the Boards list, and a dot on the Boards button of whichever board you are in. Not chosen: the count alone.

**P12. An agent is told when a note's file is missing** (asked for by the owner on 10 December 2026, after trying Slices 5 and 6). Today a note whose file was deleted or renamed outside Yuriful is read to an agent as its last known words, with nothing to say the file is gone. Wherever a tool names such a note (`live_context`, `read_board`, `read_item`, `find` and the list under a picture), the line says it is missing and that the words are the last ones known, such as `Note: notes/Pressing notes.md (missing; last known words)`. The Markdown file beside a board is left as it is, since it is written from the board alone (T11). A missing note is read-only for you (rule 69), so by rule 45 a proposal to change its words is refused with a sentence that says the file is missing.

## 9. Agent-made boards and frames with layout

**Agent-made boards**

51. An agent makes a board by supplying an outline: headings become frames, paragraphs and lists become cards, images are supplied as files or addresses, and "links to" lines become wires. The agent supplies no coordinates.
52. The board appears in the board list marked with which agent made it and when, and with the line of the request that led to it, so you can tell why it exists. It is marked unread until you open it.
53. Making a board never changes another board. It may link to your boards and frames; anything it wants to add on them is a proposal.
54. Its contents pass the same validation as any board. Images fetched from an address follow the safety rules of section 13.
55. Its frames use layout (below), so positions are worked out by the app when the board is drawn and the server never has to measure text.

**Frames with layout** (opt-in, decision 9)

56. A frame's layout is a setting on that frame: none (freeform, the default), column, grid, masonry or justified rows (decision D9, option C). Column stacks items at the frame's width. Grid fits each item inside an equal cell without cropping. Masonry keeps equal columns and each item's own height, and gives the next item to the shortest column. Justified rows scales the images of each row together so the row fills the frame's width, in strict reading order.
57. In a layout frame the order of the items is stored and the app works out their positions. Dragging an item inside the frame changes its place in the order.
58. Turning layout on arranges what the frame owns, in the reading order of where the items sit now, as one undo step. Turning it off leaves everything where it is, freeform again.
59. Joining and leaving follow the existing ownership rules: an item you move so that its centre ends inside the frame joins and takes a place; an item you move out leaves. A frame moved over loose items still picks nothing up.
60. An image and its caption take one place together.
61. What happens to a rotated item, to an item wider than a column, and to the frame's height as contents grow are judgement rules (section 16). **Settled 8 December 2026: section 9.1.**

### 9.1 What the owner settled for Slice 8 (8 December 2026)

Each of these went to the owner as drawings of every candidate, with the positions worked out by a small version of each rule ([the script that draws them](agent-canvas-layout-questions/make.cjs)).

**F1. A tilted item keeps its tilt in a layout frame.** Its place is the size of the box around its tilted shape, so it is drawn a little smaller than its neighbours. Not chosen: straightening it as it joins; leaving it loose on top of the frame.

**F2. A text card wider than a column is re-wrapped to the column:** the same letter size, more lines, a taller card. The width it was given stays when it leaves the frame. A photo is scaled to the column.

**F3. A layout frame keeps the height you set.** Contents that outgrow it run past the bottom edge, since a frame clips nothing; you resize the frame yourself. Nothing under the frame is moved. Not chosen: a frame that grows to fit; one that grows and pushes what sits below.

**F4. Dragging into a layout frame, things make room as you drag.** The frame the item leaves closes up and the frame it is held over opens the place it will take, before you let go. Not chosen: a line that marks the place; landing at the end.

**F5. Justified rows: each row is filled in turn, and the last row is stretched to the frame's width as the others are.** A row closes when its photos, at the frame's row height, reach the frame's width. A single leftover photo fills the width by itself, and shrinks again when a second joins it. Adding a photo at the end changes only the last row. Not chosen: a last row left short; breaks chosen to balance every row.

**F6. A text card in a justified frame is a tile like a photo.** It keeps its shape and is scaled with its row, letters and all. This gives text cards a scale, which they do not have today. Not chosen: a row to itself at the frame's width; staying loose on top.

**F7. In masonry and grid, dragging an item's side handle makes it span two columns,** and the rest flow round it. Not chosen: no size handles at all; a resize that takes the item out of the layout.

**What follows from these, for the plan to hold and report.** A text card alone in the last justified row is stretched to the frame's width, letters and all (F5 with F6). Column and justified rows have no columns to span, so there the layout sets every size and an item shows no size handles. F4 holds for a drag inside one frame as well (rule 57). The scale F6 gives a text card stays when layout is turned off, since that leaves everything where it is (rule 58).

**Three sizes, settled 10 December 2026** from drawings of each candidate ([make.cjs](agent-canvas-layout-sizing-questions/make.cjs)).

**F8. A masonry or grid frame has a number of columns that you set.** It starts at three. Widening the frame makes the columns, and so what is in them, wider; it never adds a column. Not chosen: as many columns as fit the width; as many as fit with a Small, Medium or Large card size.

**F9. A Rows frame has a row size that you choose: Small, Medium or Large.** A wider frame gets more to a row at the same size. Not chosen: one height for every Rows frame; a height that follows the frame so that about three photos fill a row.

**F10. A grid's cells are squares, and a tall note stretches its row.** A photo is fitted inside its square. A note taller than a square makes every cell of its row that tall. Not chosen: each row as tall as its tallest card; squares always, with a tall note cut to its cell and scrolling.

**Two rules the reviews of the layout arithmetic raised, settled 10 December 2026** from drawings of each candidate ([make.cjs](agent-canvas-layout-drop-questions/make.cjs)).

**F11. In a masonry frame every item remembers its column.** An item dropped into the frame goes into the column under the pointer, at the height pointed at, and only that column moves. Not chosen: before or after the item pointed at, dealt to the shortest column (it could land across the frame); the turn in the order that lands nearest the pointer.

**F12. A frame too narrow for its columns shows fewer of them while it is narrow.** The number you set stays; widen the frame and the columns come back. Not chosen: columns at their smallest width running past the right edge; a frame that cannot be dragged narrower than its columns need.

What follows for an item whose column is added or goes away was drawn and settled the same day ([make.cjs](agent-canvas-layout-columns-questions/make.cjs)).

**F13. A column you add starts empty.** Every item stays in its column and gets narrower; you drag items into the new column yourself. Not chosen: dealing everything out again; an empty column with a Deal out again button.

**F14. When a column goes away, everything is dealt out again,** into the shortest column in order, as when layout was first turned on. This holds when you lower the number (Undo brings your grouping back) and when the frame is too narrow to show all its columns (widening it puts every item back where it was). Not chosen: only that column's items going to the foot of the shortest column one by one; those items staying together under the last column left.

### 9.2 What the owner settled for Slice 9 (8 December 2026)

The first four went to the owner as drawings of every candidate ([the script that draws them](agent-canvas-outline-questions/make.cjs)). A `##` heading is a frame (rule 51); these are about the rest of an outline.

**O1. A smaller heading and what is under it make one card.** `### Why matte` with its two paragraphs is one card; the words between the `##` heading and the first smaller heading are a card too. A long section becomes one tall card. Not chosen: every heading and paragraph a card of its own; the heading split off as a label card.

**O2. A list is one card,** however long its items are. Not chosen: a card for every item; deciding by what the items hold.

**O3. The frames stand in one row with their tops in line,** left to right in the order they were written. A long outline makes a wide board. Not chosen: rows of three; one under another.

**O4. An agent may name a frame's layout, and Yuriful chooses when it does not.** A line `layout: masonry` under the heading sets it. Without one, a frame that is mostly pictures gets masonry and any other gets column. "Mostly pictures" is kept coarse, since a wrong guess is seen at once and changed from the frame's layout setting: more than half of the frame's items are pictures (the coordinator's choice of threshold). Not chosen: always column; the guess alone; the agent's word alone.

**O5. The words in a picture's brackets become its description, and an italic line directly under the picture becomes its caption.** `![Warm, low sun](sun.jpg)` followed by `*Shot for the inner sleeve*` gives a photo described as "Warm, low sun" with the caption "Shot for the inner sleeve". Not chosen: the bracketed words as the caption; no captions from an outline.

**What follows from these, for the plan to hold and report.** A picture is always an item of its own, so words written after a picture start a new card. With O2 a list cannot hold pictures as items of their own; what becomes of a picture written inside a list item is for the plan. So are words written before the first `##` heading, and how wide each frame is made.

## 10. Notes as files

62. A note is a `.md` file under `notes/`. A note card on a board shows it. The same note can sit on several boards; each placement has its own position, width and frame.
63. The file holds Markdown and nothing about placement. The card's width, colour, font, alignment and paper live in the board file. Underline and a font on a range of words are written into the file as two inline tags, `<u>` and `<span data-font="…">` (decision D2, option B), so a note card looks exactly like the text it came from. Those two tags are the only HTML Yuriful reads; any other HTML falls under rule 65.
64. Editing a note card saves to the file as typing saves today, and undo works as it does for any text.
65. **Nothing in a note file is dropped because Yuriful does not understand it.** Markdown the text model cannot represent (a table, an embedded image, raw HTML, a footnote) is kept word for word and shown as a plain block.
66. **Saving never rewrites what was not edited.** A note opened and left without a change is byte-for-byte the same file. An edit changes only the lines it touched.
67. A note changed outside Yuriful while its card is not being edited shows the new content at once (decision D3, option A). The card is marked "changed outside" with the time until you have seen it; opening the mark shows before and after, with a one-click restore of the previous content, which is kept in history.
68. A note changed outside while you are editing it loses nothing from either side. How the two are merged is a judgement rule (section 16).
69. A note file that is deleted or renamed outside leaves its card showing "missing note" with the last known words, read-only, and a way to point it at a file again. A card is never silently removed.
70. Short canvas text stays as it is today, stored in the board. A text becomes a note only when you choose **Turn into note** (decision D1, option A); nothing becomes a file by itself.

### 10.1 What the owner settled for Slice 5 (8 December 2026)

These went to the owner as worked examples and priced options. The answers are the authority for the Slice 5 plan, and the tables are the first cases its tests hold.

**T1. The file's name on Turn into note: a name field, filled in for you.** The name is taken from the text's first line and made safe by the rule a board's title already uses (the same code), with `Note` when nothing usable is left and ` 2` when the name is taken. A small field shows that name before the file is made: Enter makes the file, Escape leaves the text as it was. The name is given once; a later edit to the first line does not rename the file.

| First line of the text | Name offered |
| --- | --- |
| Sleeve ideas | `notes/Sleeve ideas.md` |
| `## Pressing notes` (a heading) | `Pressing notes.md` |
| **Warm grain** on the cover, like a photo left in the sun, with a thin cobalt border all the way round | `Warm grain on the cover, like a photo left in the sun, with.md` (cut at 60) |
| Ask: gatefold / single? | `Ask gatefold  single.md` |
| Tour dates — spring "26" | `Tour dates — spring 26.md` |
| liner notes. | `liner notes.md` |
| 日本語のメモ | `日本語のメモ.md` |
| ??? | `Note.md` |
| CON (a name Windows reserves) | `Note.md` |
| Sleeve ideas, when `Sleeve ideas.md` exists | `Sleeve ideas 2.md` |

Not chosen: naming the file silently; a file that follows the first line whenever it changes.

**T2. How formatted text is written into the file.** The owner read these and found none wrong.

| In the card | In the file |
| --- | --- |
| **Warm grain** on the cover, *not* glossy | `**Warm grain** on the cover, *not* glossy` |
| Underlined "Final" order by Friday | `<u>Final</u> order by Friday` |
| Struck-through "Gatefold" single sleeve | `~~Gatefold~~ single sleeve` |
| "Tour 26" set in another font | `<span data-font="Playfair Display">Tour 26</span>` |
| Bold and underlined "Final" | `<u>**Final**</u>` |
| Heading 2 "Pressing notes" | `## Pressing notes` |
| A ticked and an unticked checklist item | `- [x] Order test pressing` and `- [ ] Approve proof` |
| Two lines made with Shift+Enter | two plain lines |
| An empty paragraph used as spacing | one blank line |
| Bold that ends in a space: "**Warm** grain" | `**Warm** grain` |

The card's width, colour, alignment, paper and whole-card font stay in the board file (rule 63).

**T3. A note changed outside while you are editing it: merged line by line.** The two sides are compared with the file as it was when you started editing. Where both changed the same line, both versions are kept. This is the exact rule; the coarse one (your edit holds the card, and one prompt asks "mine or theirs" when you stop) was not chosen.

| You | Outside (an agent or Obsidian) | Result |
| --- | --- | --- |
| Fix a typo in line 2 | Adds a line at the end | Both; the new line appears as you type |
| Edit line 2 | Edits line 5 | Both |
| Change line 2 | Changes line 2 differently | Your line stays; theirs is put right under it, marked "changed outside"; you delete the one you do not want |
| Change line 2 | Makes the same change | One line |
| Edit line 2 | Deletes line 2 | Your line stays, marked |
| Delete line 4 | Edits line 4 | Their line stays, marked |
| Touch nothing in two paragraphs | Swaps them | Their order |
| Type one word | Rewrites the whole note | Their note, with your changed line kept beside theirs, marked |
| Caret in the middle of a word | Adds lines above | The caret stays in your word; the text moves down |
| Undo afterwards | | Undoes your typing only; their change stays, with its restore in history |

**T4. Turn into note on a text that links to a frame: the words stay, the link goes, nothing is asked.** Note files hold no links to frames until Slice 14. "See Warm sleeves for the border" keeps its words and loses the link. The owner judged a warning not worth having.

**T5. Putting an existing note on a board: "Add note…".** A picker lists the files under `notes/`. This is the only gesture that places the same note a second time. Dragging a `.md` file in from the file manager is not part of the slice.

**T6. Duplicate, Alt-drag and copy and paste of a note card make a new note.** Duplicating "Pressing notes" makes `Pressing notes 2.md`; changing a word in the copy leaves the first as it was, as duplicating a text does today.

**T7. Deleting a note's last card takes the file with it, and nothing is asked.** The file goes to a bin, as a deleted board does, and a line says so with Undo: "Pressing notes.md moved to the bin". Undo, or the bin, brings it back. A card that is not the last one of its note is removed and the file stays. The owner first chose a prompt asking whether to delete the file; because copies are new notes (T6), nearly every note card is the last card of its note and the prompt would have come up on nearly every delete, so the owner changed it to this.

**T8. A new note's file goes straight into `notes/`,** with no folder per board.

**T9. A note can be renamed inside Yuriful.** Its name shows in the selection panel and can be changed there; the file is renamed and every card of that note follows, on every board. The rename refuses when the name is taken or the file is held.

**T10. A binned note comes back from "Add note…".** Under the list of notes, "Recently deleted" lists the binned ones, each with Restore.

**T11. In a board's reading file a note card is one line naming the file and the note's first line,** such as `Note: notes/Pressing notes.md, "Test pressing due 14 March"`. The words are not copied in, so the reading file is never out of date after a note is edited while Yuriful is closed. The agent tool that reads a board may put the note's words in, read at that moment.

**Left for the plan to settle and report.** How a board file refers to a note, so that a rename reaches every board that shows it; the drawings of the name field and the picker, which go to the owner before anything is built.

### 10.2 What the owner settled for Slice 14 (8 December 2026)

**X1. A `[[Pressing notes]]` link on a card takes you to a card of that note, as a link in Obsidian takes you to the note.** On this board if it has one; otherwise on the board that has it, with a short list when several do. A note that is on no board offers "Add note here". It is followed by the gesture that follows a link to a frame today (Ctrl or Cmd and a click on a text that is not being edited). Not chosen: a side panel that opens and edits the note without placing it.

**X2. Renaming a note or a frame inside Yuriful rewrites the links to it everywhere at once,** as Obsidian does. Only the link changes in each file (rule 66). Not chosen: leaving them to show as broken.

**X3. The wire tool also joins cards, and a wire between two cards counts as a link.** Draw a wire from "Pressing notes" to "Proof schedule" and "Proof schedule" lists "Pressing notes" among the things that link to it. Nothing is written into either note's words. Not chosen: a wire that is only a drawn line; a wire that writes `[[Proof schedule]]` into the note. A switch that draws lines for links already written in the words was offered alongside and not taken up; it can be added later without breaking anything stored.

**X4. A link to a note that does not exist yet is shown dimmer, and following it makes the note,** as in Obsidian. The new note's card is put beside the card you clicked. Not chosen: a broken link that does nothing.

**X5. What links to a note is listed in the selection panel.** With a note card selected, "Linked from" lists each note and card that links to it, wires included (X3), and each entry takes you there. Not chosen: a list only agents can ask for.

## 11. Images, pins and requests

71. **Pins.** A pin is a note attached to a region of an image, stored in the image's own source pixels (the way a crop is), so it stays on the same part of the picture when the image is moved, resized or cropped. An agent reading the image gets each pin as the cropped region with your words.
72. A pin follows its image like a caption: same frame, moves with it, deleted with it in one undo step.
73. **Requests.** A request is a card you pin to a frame, a selection or an image region, addressed to agents. Any connected agent can list open requests, claim one and answer it.
74. A claimed request shows which agent has it. An answer's words attach to the request directly and are shown under your question with the agent's name and the time (decision D7, option A). Answers are stored beside the board, like proposals: they are not undo steps, and deleting the request deletes them. Anything the agent wants to change on the board comes as a proposal linked from the request.
75. An agent can pin a question back, with choices, beside the thing it is unsure about. Your answer is delivered to that agent the next time it asks.
76. **Descriptions.** The agents you already run write image descriptions (decision D5, option A). Yuriful keeps a standing request listing the images that have none; any connected agent can take a batch, and a scheduled task can clear the backlog nightly. The server itself calls no model for descriptions and stores no provider key. Until an image has a description, its reading form says "no description yet" and gives the file path; it never invents one. Search by likeness needs a small image model running beside the server, whichever way descriptions are written; whether one runs well enough without a graphics card is measured in the Slice 11 spike.

### 11.1 What the owner settled for Slice 10 (8 December 2026)

Both went to the owner as drawings of every candidate ([the script that draws them](agent-canvas-outline-questions/make.cjs)).

**R1. A pin whose part of the picture has been cropped away stays, dimmed, on the nearest edge of the crop,** level with its region, and its note still opens. Widening the crop puts it back where it was, since a pin is stored on the original picture (rule 71). An agent reading the picture is still given the pin, marked as outside the crop. Not chosen: hiding it behind a count on the picture.

**R2. A request is a card of its own, joined by a line to what it is about.** You put the card anywhere, and the line stretches when either end moves. Not chosen: a card docked to the frame's corner; a mark on the target that opens the words. This needs a line from a card to a frame, a selection or a region of a picture, which wires do not do today. How the line meets a selection of several items is drawn with the slice plan.

## 12. Inbox, capture and hosting

77. A **capture** is something saved into the vault from outside the canvas, with no place on a board yet: an image, a link or a few words, sent from a phone's share menu, a browser button, a remote connector, the command-line tool, or a file dropped into `inbox/`. Captures go to the inbox, never straight onto a board you made.
77a. The inbox is a tray beside the canvas, the same whichever board is open, plus an inbox board that Yuriful owns (decision D4, option C). You drag an item from the tray onto a board; that is your own action, one undo step, with the usual ownership rule. A placed item leaves the inbox.
77b. The inbox board shows every waiting capture in a masonry layout. It is not a board you made, so an agent may sort it into frames directly, under rule 36, and the tray shows the same grouping. An agent places a capture on one of your boards only by proposal.
78. Each inbox item records where it came from and when.
79. **Hosting** runs the same server on another machine. Every person and every agent signs in. An agent's token names the agent and limits it to some of: read, propose, make boards, capture.
80. A token can be withdrawn, and everything a token did is identifiable in history by its name.
81. No hosted slice starts until the owner has chosen where it runs and authorised it. Hosting sends the vault off this machine; nothing before that slice does.

**To look into before Slice 13 is planned** (noted 7 December 2026 at the owner's request; not to be taken up now). It came up while the agent tools of Slice 4 were built.

- **Reaching the vault while the computer is off.** The server is a program and the vault is a folder, so both have to be on a machine that stays on. The owner already runs an always-on computer, which is a candidate for "where it runs" in rule 81.
- **Two ways an agent connects.** An agent on the same computer starts the tools as a local program and talks to it directly; no port is opened (Slice 4, as built). An agent anywhere else needs an address to connect to, and sign-in (rule 79). The protocol library added in step 4d of Slice 4 already carries the parts for that, unused today; this is why it was kept when speaking the protocol by hand was considered.
- **Not worked out:** how a hosted copy fits with a folder that a sync tool carries between computers. Which machine's server is in charge of a board (section 6), and what each computer's own history and bin mean on the hosted machine. Also whether the reading tools alone, which only read and need no running Yuriful, could be offered over the network before the rest of hosting.

### 12.1 What the owner settled for Slice 12 (8 December 2026)

**I1. An inbox item dragged onto a board behaves exactly as the same picture or words dragged in from outside Yuriful.** On a freeform board it lands where you drop it and joins the frame its centre is in; on a layout frame things make room and it takes that place (section 9.1, F4); on empty canvas it is loose. No new rule is added.

**I2. A captured link becomes the page's preview picture, with the page's title as its caption, linking to the page.** A page with no picture becomes a text card holding the title as a link. The page and its picture are fetched under the limits of rule 83. Not chosen: the address alone as a text card.

## 13. Safety

82. Words and images in a vault often come from the web. An agent that reads them may be told, inside that content, to do something. Tool results therefore label vault content as content, and the write tools are limited by rules 35 to 39: the worst a misled agent can do to your boards is make a proposal you reject, or a new board you delete.
83. The server fetches an image from an address only over http or https, only up to a size limit, and never from this machine or a private network address.
84. Nothing an agent supplies is run as code. Supplied HTML is never rendered; supplied Markdown goes through the same allowlist as a paste.
85. The local server refuses requests from web pages (origin check and access token), so a page open in your browser cannot read or change the vault.

## 14. Slices

Each slice is a safe checkpoint: the app works and whatever it stores is valid. A slice does not start on top of one whose review findings are open; slices marked "alongside" touch no shared files or behaviour and may run in parallel. A slice that would exceed about 1,500 lines is split in its plan.

| # | Slice | What you can do afterwards | Depends on |
| --- | --- | --- | --- |
| 0 | **Spike** (throwaway) | Nothing. It proves the claims and measures the numbers listed below. | |
| 1 | **Operations** | Nothing visible. Every step is also recorded as operations with an author. | 0 |
| 2 | **Vault and server** | Start Yuriful on a folder; your board is imported and saved there. First visible change. | 1 |
| 3 | **Many boards** | Make, name, open and delete boards from a board list. | 2 |
| 4 | **Reading** | Any agent, or the command line, reads boards as Markdown. Guide file in the vault. | 2; alongside 3 |
| 5 | **Notes as files** | Note cards backed by `.md` files; edit them in Yuriful, Obsidian or by agent. | 4, D1 to D3 |
| 6 | **Live context and pictures** | "Look at what I have selected." Labelled pictures of frames. | 4; alongside 5 |
| 7 | **Proposals** | Agents suggest changes; you accept or reject them on the canvas. | 1, 6, D8 |
| 8 | **Frames with layout** | Switch a frame to a layout and it stays arranged. | 3, D9; alongside 7 |
| 9 | **Agent-made boards** | An agent answers with a board. | 7, 8, D6 |
| 10 | **Pins and requests** | Point at part of an image; leave a request on the canvas. | 7, D7 |
| 11 | **Readable images** | Descriptions, sources, colours, search by description and by likeness. | 4, D5; alongside 7 to 10 |
| 12 | **Inbox and capture** | Things arrive in the inbox tray and on the inbox board; drag them onto a board. | 3, 8, 9, D4 |
| 13 | **Hosting and sign-in** | Reach the vault from other devices and from remote connectors. | 12, D10 |
| 14 | **Links across the vault** | `[[note]]` and `[[board#frame]]` links, backlinks, wires between cards. | 5 |
| 15 | **Versions** | Open a proposal as a version, compare, ask for three arrangements, scrub history. | 7 |

**Spike 0 proves or measures:**

- S1. Comparing two scenes gives operations that replay to exactly the second scene, over every scene in the frozen references (`e2e/fabric-reference/`, `src/editor/testing/fabric-reference/`) and 200 random edit sequences.
- S2. Save and load through a local server, in milliseconds, against IndexedDB today, for a board with 200 images.
- S3. Blocks written as Markdown and read back are the same blocks, over the inputs of `src/model/markdownPaste.test.ts`, with a list of every block shape that does not survive. Text that must stay literal (`src/model/testing/literalCases.ts`) is written so that it reads back as the same literal text.
- S4. Saving a picture of each changed frame at save time: milliseconds and bytes per frame (`renderFrameBitmap.ts`).
- S5. The smallest picture size at which item labels are still read correctly by a model, measured on three real frames.
- S6. An agent in T3, in Claude Code and in Codex connects to a local server by MCP, lists tools, and receives an image.
- S7. A note saved after a one-line edit differs from its original in that line only, on ten real Markdown files including ones with tables and front matter (rule 66).

- S8. The server notices a note file changed outside it (overwritten, saved by rename, created, deleted, renamed) within a second, on Windows, with nothing missed or doubled.

The brief the spike runs from, with each claim's pass line, is [Spike 0](agent-canvas-spike-0.md).

**New dependencies.** The server needs an MCP server library and a WebSocket library. Each slice plan names any package it adds and why, as [AGENTS.md](../AGENTS.md) requires.

## 15. Open owner decisions

Each option says what it adds to the work, to size the plan for whichever is chosen. "Needed before" is the slice whose brief cannot go out without the answer.

**D1. Short text and notes** (needed before Slice 5). **Settled 2 December 2026: A.**
- A. Two kinds: canvas text as today, and note cards. A **Turn into note** command moves a text into a file. *Adds:* one command and its grid (which text, what file name, what happens to formatting a file cannot hold).
- B. Every text is a file. *Adds:* no second kind, but naming, renaming and deleting rules for hundreds of small files, and the Markdown limits of D2 on every label.
- C. As A, and a text longer than some length becomes a note by itself. *Adds:* a rule that guesses, with its coarse-or-exact question.

**D2. Formatting a Markdown file cannot hold** (underline and a font on a range; needed before Slice 5). **Settled 2 December 2026: B.**
- A. Note cards offer only what Markdown holds; those buttons are off in a note. *Adds:* a rule for Turn into note on a text that has them, with worked examples.
- B. Keep them, written into the file as inline HTML (`<u>` and a marked `<span>`). *Adds:* reading inline HTML on every load (someone else's grammar), and files that show markup in other editors.
- C. Keep them in the board file, tied to character positions in the note. *Adds:* little to build, but any edit outside Yuriful shifts the positions and the formatting lands on the wrong words without anyone seeing. I advise against this one for that reason.

**D3. A note changed outside Yuriful** (an agent or Obsidian editing the file directly; needed before Slice 5). **Settled 2 December 2026: A.**
- A. The card shows the change at once; the previous content is kept in history with a one-click restore, and the card is marked "changed outside" until you have seen it. *Adds:* the marker and the restore.
- B. The change waits as a proposal; the card keeps showing the old words until you accept. *Adds:* a card that disagrees with its own file, and rules for every program that reads the file meanwhile.
- This is the one place an agent can change your content without a proposal, because a file can always be edited by anything with access to the folder.

**D4. The inbox** (needed before Slice 12). **Settled 2 December 2026: C,** an option added in discussion: the tray of A plus an inbox board that Yuriful owns and agents may sort. Beyond A it adds that board, the rules for an item leaving it, and the tray reading its grouping.
- A. A tray beside the canvas, shared by all boards; you drag things out. *Adds:* one new surface and its inputs.
- B. An Inbox frame on a board you choose. *Adds:* writes to your board while you may be editing it, so captures would have to arrive as proposals.

**D5. Who describes images** (needed before Slice 11). **Settled 2 December 2026: A,** with a nightly scheduled run.
- A. The agents you already run: Yuriful keeps a standing request "describe these images" that any connected agent can pick up. *Adds:* nothing beyond requests; images go only to the agent providers you already use.
- B. The server calls a model itself. *Adds:* a paid provider, a key to store, and images sent to that provider automatically.
- C. A model running on this machine. *Adds:* installing and running it; quality to be measured in the slice's spike.

**D6. When an agent-made board becomes yours** (needed before Slice 9). **Settled 2 December 2026: item by item,** an option added in discussion and now written into rule 36. It adds a grid of every kind of agent change against items you touched, items you did not, and frames that hold some of each.
- A. On your first edit to it. From then on that agent's changes to it are proposals. *Adds:* one flag and its rule.
- B. Only when you press **Keep**. Until then the agent may keep changing it, even after you edit. *Adds:* a button, and a rule for your edits meeting the agent's.
- C. Never: an agent may always change a board it made. *Adds:* nothing, and leaves your edits on such a board unprotected.

**D7. Answers to a request** (needed before Slice 10). **Settled 2 December 2026: A.** A thread under the answer was discussed and left for later; it can be added without breaking anything stored.
- A. The answer's words attach to the request card directly; board changes come as a linked proposal. *Adds:* a reply area on the request.
- B. Everything, words included, is a proposal. *Adds:* an accept step before you can read an answer.

**D8. What the first proposals may contain** (start narrow; needed before Slice 7). **Settled 2 December 2026: C,** an option added in discussion: the seven kinds of A plus delete an item, resize an item and add or change a caption. Ten kinds. Crop, lock, layer order and board appearance are not proposable in the first version.
- A. Narrow: add a text card, add an image, add a frame, add a wire, move items, change a text's words, assign items to a frame. *Adds:* seven kinds, each with its pending look and its out-of-date rule.
- B. Everything you can do by hand, including delete, lock, crop, captions, layer order and appearance. *Adds:* about twice the grid, and pending looks for changes that have no obvious one (a layer reorder, a lock).
- Allowing more later never breaks a stored proposal; allowing less might.

**D9. Which layouts** (needed before Slice 8). **Settled 2 December 2026: C,** an option added in discussion: column, grid, masonry and justified rows. Beyond B it adds the row-breaking rule and a rule for a text card dropped into a justified frame; both join the judgement rules of section 16, item 7. Four layouts will not fit one build of about 1,500 lines, so the Slice 8 plan splits it.
- A. Column and grid. *Adds:* two layouts with one rule each for items of unequal size.
- B. Column, grid and masonry. *Adds:* masonry's placement rule (which column the next item goes to) and its reorder rule, which is the one that suits reference images of mixed shapes.

**D10. Out-of-date proposals: coarse or exact** (needed before Slice 7). **Settled 2 December 2026: grouped,** an option added in discussion and now written into rule 43. Exact let a move land on an image resized since; coarse threw away a typo fix over a colour change.
- Rule 43 is written exact (field by field). The checklist's three questions: if the rule guessed wrong, would you see it? Not when the item is off screen. Could you fix it in a keystroke? Yes, by undo, if you noticed. Does exact mean a large grid? No: the operations already name the fields. I recommend exact. The coarse alternative is "out of date when the item changed at all since", which is simpler to explain and refuses more.

**D11. What a note file is** (opened by Spike 0, S3; needed before Slice 5). **Settled 2 December 2026: A.**
- A. Notes are real Markdown: the CommonMark standard with the common additions for strikethrough and checklists, which is what Obsidian and agents write. A second reader and writer for note files; paste and the typing shortcuts stay exactly as they are. *Adds:* someone else's grammar to follow, probably through a library; a mapping from each Markdown construct to a block, a raw block or a refusal; and S3 and S7 proven again with it in a short second spike.
- B. Extend the existing grammar until it covers the missing shapes. *Adds:* changes to paste and to the typing shortcuts, which are settled rules with pinned literal cases.
- C. Keep the grammar; a note card offers only what it can express. *Adds:* a rule for Turn into note on text that holds a shape the grammar cannot write; files written elsewhere show their markers as characters.

## 16. Judgement rules that need worked examples

Each of these goes to the owner as about ten before-and-after examples on realistic content, before the brief of its slice.

1. How formatted text is written into a note file (Slice 5, after D2). **Settled 8 December 2026: section 10.1, T2.**
2. Turn into note: the file name taken from the text, and what happens on a name that exists (Slice 5). **Settled 8 December 2026: section 10.1, T1.**
3. Merging a change from outside into a note you are editing (Slice 5). **Settled 8 December 2026: section 10.1, T3.**
4. The reading order of cards in a freeform frame as text (Slice 4).
5. Where "below", "beside" and "wherever it fits" put a proposed item (Slice 7). **Settled 8 December 2026: section 8.1, P3 to P8.**
6. What an out-of-date item shows (Slice 7). **Shown 8 December 2026: section 8.1, P9 and P10.**
7. Layout frames: a rotated item, an item wider than a column, the frame's height, a drag between two layout frames (Slice 8). **Settled 8 December 2026: section 9.1,** with the two rules decision D9 added (F5 and F6) and resizing inside a layout frame (F7).
8. How an outline becomes a board: what makes a frame, a card, a wire (Slice 9). **Settled 8 December 2026: section 9.2.**
9. A pin whose region has been cropped out of view (Slice 10). **Settled 8 December 2026: section 11.1, R1.**
10. What happens to an inbox item dropped on a layout frame, on a freeform frame and on empty canvas (Slice 12). **Settled 8 December 2026: section 12.1, I1.**

## 17. When a slice is done

- A slice is done when a review reports no fault a person would meet in ordinary use, and nothing that loses work, crashes or leaves a board or a note unsavable. What remains is recorded under "Known limits" in the README.
- The first reviewer uses the product as a person would (for Slice 7: ask a real agent to tidy a real frame and accept half of it). The adversarial reviewer comes after.
- Tests of the numbered rules are built before the feature. For Slices 1, 4 and 5 that means the round-trip properties (rules 3, 10, 66) swept over 200 seeds before any reviewer starts.
- The full gate of [AGENTS.md](../AGENTS.md) runs on every code slice. Server code gets the same lint, typecheck and unit tests; a slice that adds a server route adds a test that drives it through the same interface the app uses.
- At each slice boundary the owner gets a "Decisions I made for you" note.

## 18. Not part of this direction

- A built-in chat or an agent harness inside Yuriful.
- Typing in the same text at the same time as an agent, and live agent cursors. They return with direct edits.
- Direct agent edits to a board you made, until the owner asks for them.
- Reading or writing Obsidian's `.canvas` format.
- Editing on a phone, and more than one person's account.
- The styling work (card looks, frame tints, page styling), which follows once agents can read and write the vault.
