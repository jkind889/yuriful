# Agent canvas, Slice 2: vault and server

**Status:** rules approved by the owner on 3 December 2026, with the five questions answered (recorded at the end). The names of pasted images (rule 12a) were confirmed the same day. How the folder travels between the owner's three computers was settled the same day (rules 22a to 22h): each computer keeps its own history. Nothing is open; 2a has started. Step 2-0 is complete: today's store is recorded as 39 tests, reviewed, and the four measurements are in ("Measured before the build: results"). **Base:** `feat/agent-canvas-slice-2`, cut from Slice 1 at `7a56347e`. **Reads with:** [the specification](agent-canvas-spec.md) (sections 3, 5, 6 and 13), [the Spike 0 findings](agent-canvas-spike-0-findings.md) (S2) and [the Slice 1 plan](agent-canvas-slice-1-plan.md) (the entry handed over with each save).

"Spec rule 24" below means a rule of the specification. A bare "rule 24" is a rule of this plan.

## What changes for the person using the canvas

This is the first slice you can see.

- **You start Yuriful on a folder.** `npm run vault -- "D:\Yuriful"` in place of `npm run dev`, and you open the same address as today.
- **The first time, your board is copied into that folder.** The copy in the browser is left as it is. From then on the header says "Saved to Yuriful" (the folder's name) where it said "Saved on this device".
- **The folder holds ordinary files.** One file for the board, with one item per line, and your images under names you would recognise. You can back the folder up or put it in Git.
- **Looking around no longer changes the board.** Zoom and pan are remembered by each browser, not written into the board, so a Git diff shows only what you changed.
- **If Yuriful is not running, the header says so.** What you do stays in the tab and is saved when it is back.
- **Every save is also written into the board's history**, with what changed and when. Nothing shows it yet; proposals and versions are built on it.

Everything on the canvas works as before. `npm run dev` without a folder keeps working on the browser's own board, as today, until that board has been copied into a vault; after that it opens the browser's copy read-only and says where the board now lives (rule 33a).

## Rules

### Starting Yuriful on a folder

1. `npm run vault -- <folder>` starts Yuriful on that folder at `http://127.0.0.1:5173`, the address the owner opens today, and prints that address. With no folder it prints how to use it and starts nothing. The command runs on Windows and on macOS.
2. A folder that does not exist is created. An empty folder becomes a vault. A folder that already holds files and is not a vault is refused, with a line saying to add `--init` if this is the folder you meant. This stops a mistyped path from scattering Yuriful's folders through your documents, and still lets you start on an existing folder of notes.
3. If the port is taken, the command says so and stops. It never picks another port by itself: a different address is a different place in the browser, so the copy of rule 30 would not find your board and your view would not be remembered. `--port` chooses another on purpose.
4. It listens on this machine only.
5. One Yuriful runs on a vault at a time. A second one started on the same folder is refused and names the first. A Yuriful that died without tidying up does not block the next start.

### What is in the folder

6. This slice creates `boards/`, `assets/` and `.yuriful/` (holding what one computer keeps for itself, the history included; rule 22b). It creates no guide file, no reading form, no previews and no inbox; those belong to later slices.
6a. What belongs to one computer and not to the vault is kept apart under `.yuriful/local/` (rule 22b says exactly what and where). Yuriful writes a `.gitignore` there so that it is never committed. Nothing under `.yuriful/local/` is needed to open the vault on another computer.
7. **The board file** is `boards/<name>.board.jsonl`. Its first line is the board itself (format number, the board's own id, title, appearance). Then comes one line per frame, per image or text, and per wire, in stacking order, back to front. Keys come in a fixed order. Moving one item changes one line. Reading the file and writing it again gives the same bytes.
8. The view is not in the file (rule 26).
9. The file is read by the loader the app already has (`parseDoc`), and a board is never written that this loader would refuse (`isLoadableDoc`, before anything is written). There is one newest shape; the four older shapes the browser store writes for older builds are not written into a vault.
10. A board file with a higher format number than this build knows opens read-only with today's "saved by a newer yuriful" message and is left exactly as found.
11. The board file's name comes from the board's title when the file is first written (examples below). It is not renamed in this slice when the title changes; Slice 3, which adds the board list, decides that.
12. **An image** is `assets/<name>-<id>.<ext>`: the name the image came in with, its whole id written as letters and digits, and an extension that follows its type (examples below; the owner chose the whole id over eight characters of it on 3 December 2026, see "The whole id in an image’s name"). The bytes are written exactly as they arrived and are never changed.
12a. **A pasted image has no name of its own** (the browser calls every one `image.png`). It is named after where it was pasted, tidied: the board, then the frame it landed in, in lower case with hyphens, then the id. The name is given once, when the image is pasted, and does not change when the board or frame is renamed or the image is moved. This follows the owner's liking for the Obsidian plugin Paste image rename, which names a pasted image after the note it is pasted into. The owner confirmed the examples below on 3 December 2026.
13. An image file, once written, is not removed or rewritten by Yuriful in this slice. An image deleted from the board stays in `assets/` (the owner's answer to question 2); a command to tidy unused images can come later.

### Saving

14. Every save names the revision of the board it was made against, and is refused, with nothing written, when the file is no longer that revision. The revision is a hash of the file's bytes, so a change made by anything at all shows up as a new revision.
14a. **An ordinary save sends what changed, not the whole board** (measurement M1). The tab sends the operations of Slice 1 and the revision it expects the board to have afterwards. The server applies them to the board it holds, and writes only when the result is exactly the board the tab expected, checked by that revision. When it is not, or when the tab has no operations to send (the very first save, the first copy of rule 30, a list that could not be worked out), the tab sends the whole board. So what the server stores is always a board the tab has named exactly, whichever way it arrived.
14b. Two saves that reach the server at the same moment are taken one after the other: exactly one of two made against the same revision succeeds (the recorded tests of step 2-0 hold the new store to this).
15. New images are written first, then the board. A board is never written that refers to an image the vault does not hold.
16. The board is written to a temporary file beside it, flushed to disk, and moved over the old file in one step. The board file is always either the old board or the new one, never part of each.
17. On Windows that step is refused while another program has the board file open (Spike 0, S2). The save retries for up to two seconds, then fails as "busy" with nothing written: the header shows "Couldn’t save" with the reason and Retry, as it does today when another tab holds the storage.
18. A save in which only the view changed sends nothing and writes nothing to the vault. (One exception, added by the second review of 2c, rule S1: while a save this tab sent may have been written without its answer arriving, the save is sent, so that "Saved" is never said of a board the folder does not hold.)
19. **A lost answer is not someone else's change.** If a save reaches the folder but its answer never reaches the tab, the tab's next save finds its own board there and carries on. It does not go read-only.
20. **History.** Each save that changed the board appends one line to this computer's history of the board (a `.jsonl` file under the folder of rule 22b): the operations of Slice 1, who made the change, when, the revision it started from and the revision it produced. The line is written after the board is in place.
21. **The history never disagrees with the board.** Applying a board's history lines in order, from an empty board, gives exactly the board in the file. To keep that true:
    - the server checks the operations it is given against the board it is storing, and when they are missing or do not produce that board, it records its own comparison in their place. A save is never refused over its history line;
    - when the server finds a board file that is not the one its history ends on (it was edited outside Yuriful, or Yuriful was stopped halfway through a save), it records the difference as one line whose author is "not recorded". For this it keeps its own copy of the board as it last wrote it, under `.yuriful/`.
22. A history line names its author as one of: you on a named device, Yuriful itself (the copy of rule 30), or "not recorded". Agents are added in Slice 7. The device's name is this computer's own name the first time Yuriful starts there, in lower case and without a trailing `.local`; `--device <name>` sets another, and the name is remembered on that computer. The owner's three are `naky` (the Windows PC), `yoru` and `seoyeon` (MacBooks).
22a. **How the folder travels between those three computers before hosting.** The owner has Obsidian Sync and iCloud (3 December). What is known about each, from their own help pages:
    - **Obsidian Sync** carries only what is inside an Obsidian vault, while Obsidian is open. Notes always; images by default; any other kind of file, the board file included, only with "Sync all other types" switched on. It skips every file and folder whose name starts with a dot, except its own settings folder, so nothing under `.yuriful/` would travel. A file over 5 MB (Standard plan) or 200 MB (Plus) is not carried.
    - **iCloud Drive** works on Windows through Apple's iCloud for Windows and syncs by itself once signed in. A file may be kept online only until it is opened, unless the folder is set to "Always keep on this device". Apple says nothing official about folders that start with a dot; people report them being damaged.
    - Either way a dot-folder cannot be relied on to travel. **The owner chose on 3 December 2026: each computer keeps its own history, and the board file's first line says which device saved it last.** The alternative, not taken, kept the history in a folder without a dot, one file per device, so that all three computers saw every save; it added joining those files into one order, a rule for two computers changing a board while apart, and a history file that stops travelling once it passes the sync tool's size limit. Rules 22b to 22g follow from the choice.
22b. **Only the board file and the images are shared.** Everything else Yuriful writes belongs to one computer and lives under `.yuriful/local/<this computer's own name>/`: the history, its own copy of each board as it last wrote it (rule 21), the access token, the mark that Yuriful is running, and the device name. Because the folder carries the computer's name, a sync tool that does carry `.yuriful/` still cannot make two computers write one file. This replaces the flat `.yuriful/local/` of rule 6a and the `.yuriful/history/` of rule 20.
22c. The first line of a board file names the device that saved it last. It does not carry a time, so while one computer keeps saving, that line does not change and moving one item still changes one line.
22d. **A change that arrives from another computer** is found the same way as any change made outside (rule 21): the board file is not the one this computer's history ends on. It is written into this computer's history as one line. Its author is you on the device the file names, when that is another device; it is "not recorded" when the file names this device or none. The individual saves made on the other computer are not known here until hosting gives all computers one history.
22e. If two computers change one board while apart and the sync tool keeps one, the other computer's changes are still in its own history. Nothing in this slice brings them back by itself; that is what Versions (Slice 15) is for.
22f. Files are safe on both systems: names are stored in one Unicode form (NFC), hold no character Windows refuses, and never differ only by upper and lower case. A board file is written with plain line feeds and read with either kind of line ending, so a tool that changes line endings changes the revision and nothing else; no history line is written for a change that leaves the board the same.
22g. A board whose images have not all arrived yet opens read-only with today's "could not be loaded" message (rule 24) and opens normally on a reload once they have. A second board file in `boards/`, such as the copy a sync tool makes when two computers disagree, is left alone: this slice opens the first board file in name order, and the board list of Slice 3 is where the others appear.
22h. *Not verified:* nobody can run Yuriful on macOS from here. The command and the server are written for both systems. *The first real test was the run on `seoyeon`: see "First run on macOS".*
23. **History is written small** (measurement M2). A change to a long text is stored as the part that changed, with the part it replaced, not as the whole text twice. Nothing is lost by this: every line can still be applied forward and taken back. The same small form is what the tab sends in rule 14a. Pass lines, tested: five words added to a 5,000-word card cost under 1 KB in the history, plain or rich; an hour of writing at the rate M2 used stays under 2 MB.
23a. History is never trimmed in this slice.

### Loading

24. Loading fails closed, as today. A board file that cannot be read, a board that names an image whose file is missing or will not decode, and a board from a newer Yuriful each open read-only with today's message, and nothing in the folder is changed.
25. Loading never writes the board file or an image. The only thing a load may write is the history line of rule 21.

### The view

26. Each browser remembers its own zoom and pan for each board. Panning and zooming never change the board file and never add to its history.
27. A board opened in a browser that has no view for it yet opens at the default view. The copy of rule 30 carries the view over, so your board opens where you left it.

### The tab and the server

28. The app and its interface are served from one address. A request is answered only when all three hold: it is addressed to this server by its own name (`localhost`, `127.0.0.1` or `[::1]` and its port); it comes from the app's own page or from no page at all; and it carries the vault's access token. Anything else is refused and nothing is read or written. The token is made the first time Yuriful starts on the folder on this computer, kept in this computer's own folder (rule 22b), and handed to the app's page as a cookie that scripts cannot read and other sites cannot send.
29. **Yuriful not running.** A save that cannot reach the server shows "Can’t reach Yuriful" in the header. The board stays editable in the tab. The save is tried again by itself (after 2 seconds, then at growing intervals up to 30), and at once on Retry. When the server is back and the board there is still the one this tab last saved, the save goes through. Leaving the tab meanwhile raises the browser's own "changes may not be saved" warning, as an unsaved board does today.
30. **The first copy.** When a vault with no board is opened in a browser that holds a board at this address, that board and its images are copied into the vault before the canvas becomes editable, and a notice says: "Your board was copied to `<folder>`. The copy in this browser is unchanged." Its history starts with one line whose author is Yuriful.
31. The browser's storage is only read by the copy: nothing in it is written, upgraded or cleaned up.
32. A browser board that today would open read-only (unreadable, from a newer build, an image that will not load) is not copied. The tab shows it read-only with today's reason, and the vault stays empty. A broken board in the browser never becomes a broken board in the vault.
33. A vault that already has a board never copies one from the browser, whatever the browser holds.
33a. **The old way of starting, after the copy.** A browser whose board has been copied into a vault remembers that. Started without a folder (`npm run dev`), it opens its own copy read-only and says: "This board now lives in your vault `<folder>`. Start Yuriful on that folder to work on it." A browser that never copied a board works as today. The mark is kept beside the browser's settings, not in the board's storage, so rule 31 still holds.
34. **Two tabs** behave as today: a tab never overwrites a board changed since it loaded or last saved. It goes read-only with Reload, and what it had not saved is not saved. Opening the second tab read-only at once, with a way to take over, was priced and left for the slice that brings the held connection (Slice 6). The message says "changed in another tab" when Yuriful wrote the change and "changed outside Yuriful" when something else did.
35. **A board file changed outside Yuriful while it is open** is noticed at the tab's next save or reload, not at the moment it happens. The tab's save is refused and the tab goes read-only as in rule 34. On reload a valid file is the board; an invalid one opens read-only with the reason and is left exactly as found (spec rule 20). Noticing at the moment it happens comes with the file watcher of Slice 5.
36. **Closing the tab straight after an edit** never loses the edit silently: either it reached the vault, or the browser's leave warning was shown. As today, closing inside the half second before a save shows that warning. The save itself is sent the moment the page is hidden, as the small request of rule 14a, marked for the browser to deliver after the page has gone. It leaves at once: it does not wait for a save already on its way, and it does not wait for anything else. M1 measured this form arriving in 480 of 480 closes; the whole board, at 500 items, arrived in none.
36a. *Known limit.* An image added in the half second before the tab closes is too large to send that way. The leave warning is its only protection, as rule 36 says.

### Words on screen

Every string below is new or changed; the implementer checks them against the `clean-copy` skill. `<folder>` is the vault folder's own name.

| Where | Today | With a vault |
| --- | --- | --- |
| Header, saved | Saved on this device | Saved to `<folder>` |
| Header, empty board | Nothing on this board yet. Changes save automatically on this device. | Nothing on this board yet. Changes save automatically to `<folder>`. |
| Header, server gone | | Can’t reach Yuriful. Changes stay in this tab and save when it is back. |
| Read-only, no answer when the tab starts | | Can’t reach Yuriful. Reload to try again. |
| Save failed, file held | | `<file>` is open in another program. Close it there, then Retry. |
| Read-only, outside change | | This board was changed outside Yuriful, so this tab stopped saving. Reload to continue from the saved board; changes made here since its last save are not saved. |
| Notice, first copy | | Your board was copied to `<folder>`. The copy in this browser is unchanged. |
| Read-only, copy failed | | Your board could not be copied to `<folder>`: `<reason>`. Nothing was changed. Reload to try again. |
| Read-only, started without a folder after the copy | | This board now lives in your vault `<folder>`. Start Yuriful on that folder to work on it. |

## Not in this slice

Many boards and the board list (Slice 3). The Markdown reading form, the guide file, agent tools and the command-line tool (Slice 4). Notes (Slice 5). Frame pictures (Slice 6). Watching the folder for changes as they happen (Slice 5). Fetching each image by its own address, which loads faster but changes what the editor holds (it can follow; Spike 0 measured it). Hosting and sign-in (Slice 13). Removing unused images. Renaming a board file.

No new package: the server uses what Node has.

## Worked examples: file names

These are judgements about what you expect to see in a file browser. The owner chose names as written for a file that has a name, and tidied names for pasted images (3 December). The id is the image's whole stored id, written as its 32 letters and digits.

A file that arrives with a name keeps it:

| The image arrives as | File in `assets/` |
| --- | --- |
| `hero-ref.png`, dropped | `hero-ref-3f2a9c1ee1c9a2f33f2a9c1ee1c9a2f3.png` |
| `Screenshot 2026-11-30 141233.png` | `Screenshot 2026-11-30 141233-51c09e7ff7e90c1551c09e7ff7e90c15.png` |
| `IMG_2041.JPG` | `IMG_2041-8b07d2aaaa2d70b88b07d2aaaa2d70b8.jpg` |
| `IMG_2041.JPG` copied in a file browser and pasted (it arrives with its name) | `IMG_2041-c05a18e22e81a50cc05a18e22e81a50c.jpg` |
| the same `hero-ref.png` dropped a second time | a second file, `hero-ref-a71b33500533b17aa71b33500533b17a.png` |
| `moodboard: final?.png` | `moodboard final-9c44e0b33b0e44c99c44e0b33b0e44c9.png` (Windows refuses `:` and `?`) |
| `ジャケット写真.webp` | `ジャケット写真-e2f08a1551a80f2ee2f08a1551a80f2e.webp` |
| `cover.png` that is really a JPEG | `cover-77d1c2f44f2c1d7777d1c2f44f2c1d77.jpg` (the extension follows the type) |
| a name 180 characters long | its first 60 characters, then `-4a90b6deed6b09a44a90b6deed6b09a4.png` |
| no usable name (empty, or a name Windows reserves such as `CON`) | `image-b3e7719aa9177e3bb3e7719aa9177e3b.png` |

A pasted image is named after where it lands (rule 12a; these examples are with the owner):

| Pasted | File in `assets/` |
| --- | --- |
| a screenshot, onto the board "Moodboard", in no frame | `moodboard-0d4e6a1221a6e4d00d4e6a1221a6e4d0.png` |
| a second one in the same place | `moodboard-7be3f190091f3eb77be3f190091f3eb7.png` |
| into the frame "Hero" on "Moodboard" | `moodboard-hero-51c09e7ff7e90c1551c09e7ff7e90c15.png` |
| into the frame "Type & colour" on "Album review: Blonde" | `album-review-blonde-type-colour-9c44e0b33b0e44c99c44e0b33b0e44c9.png` |
| onto a board still called "Untitled board" | `untitled-board-e2f08a1551a80f2ee2f08a1551a80f2e.png` |
| into a frame still called "Frame 3" | `moodboard-frame-3-77d1c2f44f2c1d7777d1c2f44f2c1d77.png` |
| onto the board "ジャケット案" | `ジャケット案-4a90b6deed6b09a44a90b6deed6b09a4.png` (letters of any script are kept) |
| "Copy image" in a web browser, then pasted | the same rule: it arrives as `image.png` |
| then the frame is renamed, or the image dragged to another frame | the file keeps the name it was given |
| a board and frame whose names together pass 60 characters | cut at 60, then the id |

| Board title when first saved | File in `boards/` |
| --- | --- |
| Moodboard | `Moodboard.board.jsonl` |
| Untitled board | `Untitled board.board.jsonl` |
| Album review: Blonde | `Album review Blonde.board.jsonl` |
| a title that is only characters a file name cannot hold | `Board.board.jsonl` |
| a name already taken in `boards/` | `Moodboard 2.board.jsonl` |

The alternative the owner did not take for named files and boards is a tidied name throughout: lower case, hyphens for spaces (`screenshot-2026-11-30-141233-51c09e7ff7e90c1551c09e7ff7e90c15.png`, `album-review-blonde.board.jsonl`).

## The grids

### What today's store does (the target for the new one)

Recorded in step 2-0 as `src/persistence/boardStoreContract.testkit.ts`: 39 tests written against the `BoardStore` interface alone, passing against today's store. Beyond the cells below they pin down five things an independent review (GPT-6.2 Sol, xhigh, on `234740ff`) found unrecorded: two saves started at the same moment, of which exactly one wins; a tab that has fallen behind and sends content that happens to match, which is still refused; a save that cannot complete because one of two images is missing, which writes nothing; a save that resolved and is still there after a restart; and an image of 320,000 bytes, a board appearance and an attached caption coming back exactly. The review's smaller points about how the vault differs (an unused image kept on disk, a held file that blocks only the write, a save that changes only the view) are settled when the vault store's own tests are written in 2a. The same tests then run against the server store. Three cells of the first draft of this table, written from reading the code, were wrong; the recording follows the code and the table below is corrected (marked †).

| What is stored | Load | Save | Clean up unused images |
| --- | --- | --- | --- |
| Nothing | answers "nothing yet" | writes; gives a new revision | nothing to remove |
| The board this tab knows | board, every image's bytes, its revision | writes board and new images together; new revision | removes bytes the board does not use |
| A board changed since this tab loaded | (a load gives the new one) | refused as a conflict; nothing written | does nothing |
| A board from a newer build | refused: "newer" | refused: "newer" | refused: "newer" † |
| Something unreadable, put there since this tab loaded | refused: "unreadable" | refused as a conflict | does nothing |
| A board naming an image with no bytes | loads without that image (the editor then opens read-only) | refused: "missing image" when the tab cannot supply the bytes | removes the other unused bytes † |
| Storage held by something else | fails as "busy" | fails as "busy"; nothing written | fails as "busy" (the editor ignores it) † |
| A board that would not load again | n/a | refused: "cannot be stored"; nothing opened or written | n/a |
| A milestone 1 row | loads, with a revision made of its date and content | writes over it only when it is unchanged | removes unused bytes only when it is unchanged |

In a vault: "held by something else" is the board file open in another program; "newer build" is a higher format number. A milestone 1 row exists only in the browser and matters only to the copy of rule 30.

**Where the vault differs from the recording on purpose.** Each is a rule of this plan, and the server store's subject names it instead of the test being quietly dropped: clean-up removes nothing and refuses nothing (rule 13), so the cells that expect bytes to go expect them to stay, and the cell that expects a clean-up to be refused on a newer board expects it to do nothing; an image's name comes back as its file's name without the id (rule 12; with the id until the review of 2d), which differs from the name saved when that name held a character a file name cannot; the view is not stored (rule 8).

The recording runs in Node, not in the simulated browser the other tests use: there a test can reach a real server on `127.0.0.1` and send image bytes, which the server store's run needs (checked by the coordinator with a 400 KB upload).

### The first copy (rules 30 to 33)

| The browser holds | Vault has no board | Vault has a board |
| --- | --- | --- |
| Nothing | a new, empty board; nothing written until the first edit | the vault's board |
| A board, complete | copied, then editable (rule 30) | the vault's board; no copy |
| A milestone 1 board | copied, written in the newest shape | the vault's board; no copy |
| A board from a newer build, unreadable, or with an image that will not load | not copied; shown read-only with today's reason; vault stays empty | the vault's board; no copy |
| Storage held by another tab | read-only with today's reason; reload tries again | the vault's board; no copy |
| A board, but the copy cannot be saved (server gone, file held) | the browser's board shown read-only with the reason; nothing changed; reload tries again | n/a |
| Two tabs open the empty vault at once | one copies; the other's copy is refused and it reloads onto the vault's board | n/a |

### Who may ask (rule 28)

| The request | Answer |
| --- | --- |
| From the app's page, with the token | answered |
| From the app's page, without the token | refused |
| From a page of any other site, with or without the token | refused |
| From no page (a script on this machine), with the token | answered |
| Addressed to the server by any other name (a site pretending to be this machine) | refused |

### A save cut short (rules 15 to 21)

| Yuriful stops after | In the folder | The next start |
| --- | --- | --- |
| writing a new image | an image no board uses | nothing to do |
| writing the temporary board file | the old board; a stray temporary file | the temporary file is removed |
| moving the board into place | the new board; history one line short | the missing line is recorded, author "not recorded" (rule 21) |
| writing the history line | new board, complete history; the server's own copy is one save old | the copy is refreshed from the board |
| everything, but the answer never reached the tab | all complete | the tab's next save carries on (rule 19) |

### New surfaces

No new surface on the canvas. Outside it: the command's own output (rules 1 to 5), the header's save label and its detail (existing control, new words), one notice (existing notice area), and the read-only banner with two new reasons (existing banner).

## Measured before the build: results

Measured on 3 December 2026 by Claude Opus 5.5 on high, on this machine (Windows 11, Node 24.19, Playwright's Chromium, headless). The scripts, raw results and full report are on the throwaway branch `t3/measure-vault-save-history` under `spike/slice-2/`. The coordinator reran M2 and M3 and got the same numbers.

| | Question | Result | What it changed |
| --- | --- | --- | --- |
| M1 | Does a save sent as the tab closes arrive? | The browser lets a closing page send 65,536 bytes in all. A 500-item board is 124,880, so the whole board arrived in 0 of 20 closes. The operations alone (0.3 to 1.6 KB) arrived in 480 of 480. | Rules 14a, 36 and 36a |
| M2 | How fast does history grow? | 22 MB an hour of writing in a 500-word card, 42 MB at 2,000 words, 90 MB for a 2,000-word card with lists and headings. Each save restated the whole text twice. Arranging is 0.3 to 2.4 MB an hour. | Rule 23 |
| M3 | What does checking each save cost the server? | Applying the operations to a 500-item board takes 2 ms and comparing 0.2 ms. The slow part (5 to 9 ms, with single saves up to 80) was reading whole boards back three times, which rule 14a's check by revision does not do. At 2,000 items applying takes 10 ms. | Rule 14a |
| M4 | How long do other programs hold a file just written? | 1 rename refused in 12,000, and it went through 51 ms later. | Confirms the two seconds of rule 17 |

Not measured, and said so in the report: a person closing a real Chrome window (the closes were made by the test tool), a tab that is only hidden, and which program held the file in M4. Closing the whole browser the way a crash would sent nothing at all, by any method; that is what the leave warning and the half-second save are for.

The questions as they were put:

- **M1. A save sent as the tab closes.** Edit, then close the tab inside the half-second before the save would have gone, twenty times each on boards of 10, 500 and 2,000 items. Does the edit reach the vault? The browser limits what a closing page may send to about 64 KB, and a 500-item board is about 132 KB. If the whole board cannot be sent, the closing save sends only the operations (under 1 KB for ordinary edits) and the server applies them to the board it holds, which Slice 1 proved exact. If neither holds, this comes back to the owner.
- **M2. History growth.** Bytes added per save and per hour of real writing in a 2,000-word card, and for an hour of arranging images. Slice 1 chose to keep what was there before in every operation, which doubles a text change. If an hour of writing passes 20 MB, a rule for folding together consecutive saves of the same text is proposed to the owner before 2a's review.
- **M3. The server's check of each history line** (rule 21) on a 500-item board. Pass: under 10 ms added to a save that Spike 0 measured at 8 ms.
- **M4. How long a file just written is held** by the virus scanner and the search indexer here, to confirm the two seconds of rule 17.

## How it is built

- **Reused, not rewritten:** `parseDoc`, `serializeDoc`, `isLoadableDoc`, `referencedAssetIds`; the `BoardStore` interface, `RevisionToken`, `tokensMatch` and the error classes; `hydrateBoard`; the autosaver and its states; `diffBoards`, `applyOpsChecked` and the entry of Slice 1. The editor is given a different store and is otherwise untouched apart from the first copy and the new words.
- **New:** `src/model/boardFile.ts` (pure: a board to the lines of rule 7 and back, used by the tab and the server); `server/` (the vault on disk, the history, the request handler; Node only); `src/persistence/httpBoardStore.ts` (the `BoardStore` the tab uses with a vault); `src/persistence/viewStore.ts` (rule 26); the `vault` command.
- **The app chooses its store when it starts:** it asks its own address whether a vault is there. With one, it uses the server store; without, the browser store, exactly as today. So `npm run dev` and all 747 existing browser tests are unchanged, and the new browser tests start their own Yuriful on a temporary folder and their own port.
- **One mechanism for a save:** the tab builds the file's text, so it knows the new revision before the server answers; rules 14, 14a, 18 and 19 all read that one hash. The ordinary save and the save sent as the tab closes are the same request. The hash is worked out without waiting, so that the closing save can leave inside the handler that hears the page being hidden.
- **One small form for operations:** `src/model/opsCompact.ts` (pure) turns a list of operations into the small form of rule 23 and back, given the board they start from. The tab's requests and the history file both use it. Turning a list into the small form and back gives the same list, swept over the 200 seeds of Slice 1 before any reviewer starts.
- **Changed interface:** an entry's author becomes `{ kind: 'person'; device: string } | { kind: 'yuriful'; why: 'import' } | { kind: 'unrecorded' }`. Nothing stores the old form, so nothing migrates.
- **For every agent that works on this slice:** never start the `vault` command on port 5173 or on a folder of the owner's. Tests use a temporary folder and a port of their own.

### The pure parts (2a), fixed here so tests can be written from this document

No Node and no browser: these run in the tab and in the server alike.

```ts
// src/model/boardFile.ts
export const BOARD_FILE_FORMAT = 1
export interface BoardFileMeta {
  id: string        // the board's own id, made when the file is first written
  savedBy: string   // the device that saved it last (rule 22c)
}
/** The text of a board file (rule 7), or null when this board would not load again (rule 9). The view is not written. */
export function writeBoardFile(board: BoardState, meta: BoardFileMeta): string | null
export type ReadBoardFile =
  | { ok: true; board: BoardState; meta: BoardFileMeta }   // the board as `parseDoc` gives it, without the view
  | { ok: false; reason: 'unreadable' | 'newer'; detail: string }
export function readBoardFile(text: string): ReadBoardFile

// src/model/opsCompact.ts
export type CompactOp = unknown   // the small form of rule 23; its shape is given under "Settled while 2a was built"
/** Needs nothing but the operations: each already carries what was there before. */
export function compactOps(ops: readonly Op[]): CompactOp[]
/** `board` is the board the list starts from. Throws an `OpError` naming the operation at fault when the small form does not fit that board. */
export function expandOps(compact: readonly CompactOp[], board: BoardState): Op[]

// src/model/vaultNames.ts
/** Rule 12: `<name>-<id>.<ext>`. `idPart` is given by the server when eight characters are already taken (`imageIdPart`). */
export function imageFileName(asset: { id: string; name: string; type: string }, idPart?: string): string
/** For the server: the id part a new image file needs so that every image is still found by its own name. `otherIds` are the other images the vault holds. Null when the names could not tell this image from another. */
export function imageIdPart(id: string, fileNames: readonly string[], otherIds: Iterable<string>): string | null
/** The image type a file name stands for; '' when its extension is not an image type Yuriful writes. */
export function imageTypeOfFileName(fileName: string): string
/** Rule 12a: the name given to a pasted image, without id or extension. `frameName` is null outside a frame. */
export function pastedImageName(boardTitle: string, frameName: string | null): string
/** Rule 11. `taken` holds the names already in `boards/`, compared without regard to case. */
export function boardFileName(title: string, taken: ReadonlySet<string>): string
/** Which of `fileNames` holds the image with this id, or null when none does or the names cannot tell (then it counts as missing; never a guess). */
export function findImageFile(id: string, fileNames: readonly string[]): string | null
/** The file of every image a board names, matched all together (see "Review of 2a"). A board is loaded with this, never with `findImageFile` one image at a time. */
export function findImageFiles(ids: Iterable<string>, fileNames: readonly string[]): Map<string, string | null>
```

The first line of a board file is `{"yuriful":"board","format":1,"id":…,"savedBy":…,"title":…}` with `appearance` after `title` when the board has one. Every later line starts with `"kind"`, one of `"frame"`, `"object"`, `"wire"`, then the record's own keys: `id`, `type`, `name`, `frameId`, `assetId`, `captionOf`, `left`, `top`, `width`, `height`, `angle`, `scaleX`, `scaleY`, then the rest in alphabetical order. Keys inside a nested value are in alphabetical order; lists keep their order. The file ends with a line feed.

*Changed on 3 December 2026: the name carries the whole id and a file fits only that exact id (see "The whole id in an image’s name"). The paragraph is kept as the record of what 2a built.* An image is found by the id in its file name: whatever follows the last `-` before the extension. The id is written there as its letters and digits only, so the hyphens of the app's own ids are never taken for that last `-`, and a file's id part is compared with an id reduced the same way. The app's own ids are long random ones, and eight characters of one are enough to tell images apart; where two images in one vault would share those eight, the later file takes more of its id (`cover-3f2a9c1e.png`, then `detail-3f2a9c1e7.png` or longer). An id of fewer than eight letters and digits is written whole and matches only itself.

### Settled while 2a was built

Nothing here changes what a person sees; each was a place where this document left room.

- **A file is found by its id part alone.** A file renamed to `-3f2a9c1e.png` (its name deleted, its id kept) is still the image whose id begins `3f2a9c1e`. A file with nothing after its last `-`, or with no `-`, holds no image.
- **A name Windows reserves** is judged on the part before the first dot, so `CON.extra` is reserved too. A reserved or empty name becomes `image` (or `Board`) wherever the file name is built, so a pasted name can never produce one either.
- **A name never starts with a dot.** `.hidden.png` is stored as `hidden-` and its id: sync tools skip files that start with a dot, and the picture would not reach the other computers.
- **The cut at 60** counts the way file systems do (UTF-16 units) and never splits an emoji or any other character made of two units.
- **Letters keep their marks in a pasted name,** so names in scripts such as Hindi and Thai stay whole.
- **A board file with no `savedBy`** reads as saved by no named device (rule 22d). A byte order mark at the start is accepted. Lines of frames, items and wires may come mixed; each kind keeps its own order.
- **What is written is what a load would give back.** A board holding something the loader drops (a caption whose image is gone) is written without it, so reading a file and writing it again always gives the same text.
- **Two rows of the name tables belong to 2c,** not to the pure parts: "Copy image arrives as `image.png`" and "the file keeps the name it was given".
- **"Letters and digits" means those of any script, and their case is kept as written.** An id with no letter or digit in it has no file.
- *Known limit.* Ids made by hand that differ only in punctuation (`a-1` and `a1`), or where one is the beginning of another, cannot both have a file: `imageIdPart` gives null and the server refuses the second image. Ids that differ only in upper and lower case would get file names that Windows and macOS treat as one file. The app never makes such ids: its own are 32 lower-case letters and digits once reduced.

### Review of 2a

GPT-6.2 Sol (xhigh) reviewed `c8309115` in its own copy: lint, typecheck and 2,202 tests passed there; eight boards with long text, rich formatting, captions, wires and appearance were rewritten byte for byte; 45,150 lookups over 300 colliding ids each found the right file; writing a 500-item board took 0.77 ms. One finding to fix, three small ones fixed alongside it, and the rest recorded.

**Fixed**

- **A picture that has not arrived must never show as another picture (A).** Two images whose ids share their first eight characters are stored as `cover-3f2a9c1e.png` and `detail-3f2a9c1e7.png`. If the board and `cover` reach another computer before `detail` does, looking for `detail` alone found `cover`, since `cover`'s eight characters fit both. Rule: **a board's images are matched to files all together.** Each image takes the file with the longest id part that fits it. A file that two of the board's images would both take is given to neither, and both count as missing, so the board opens read-only until the other file arrives (rule 22g). `findImageFiles` does this; the server loads a board with it.
- **Board names that Windows and macOS treat as one file** are treated as one name here too, erring towards calling two names the same: names are compared after NFC, upper-casing and lower-casing, which catches the Greek capital sigma that lower-casing alone missed. The server also creates a board file only where none exists and takes the next number if one does (2b).
- **An animated PNG keeps its type:** `image/apng` is written as `.apng` and read back as `image/apng`.

**Recorded, not fixed**

- *Known limit.* After an image is deleted from a board its file stays (rule 13). If a later image shares its first eight characters and that later image's own file is missing, the older file is taken for it. This needs the 1-in-10,000 coincidence and a missing file together.
- *Known limit.* An image of a type Yuriful does not name by extension (anything but PNG, JPEG, GIF, WebP, AVIF, SVG, BMP and APNG) keeps its own extension and comes back without its type; the browser still shows it by its content.
- A damaged small form can pass `expandOps` when the damage is to the inserted text itself, or is built to match the short hash. Dismissed: the hash is there to catch a change applied to the wrong text, and the revision check of rule 14a and each history line's own revisions catch a wrong result.
- A taken title of 60 characters becomes 62 with ` 2`. Dismissed: the cut is on the title, and the number is added after it.
- A hand-made id with a two-unit letter at the eighth place is cut in half and then not found. Dismissed: the app's ids hold no such letter, and the image shows as missing, not as another.
- A board file from a newer format whose first line also holds a key named `constructor` is refused as unreadable where rule 10 says newer. Dismissed: both open read-only and leave the file as found, and no Yuriful writes such a key.

**Re-review of the fix** (`84f5c64e`, GPT-6.2 Sol, xhigh, in its own copy): the finding is closed and nothing in ordinary use was found. Over every order of storing six colliding ids and every subset of their files, 552,960 mappings each gave the image's own file or nothing; `findImageFile` agreed with the commit before in 553,080 comparisons; 2,000 ids against 5,000 file names took 3.5 ms; lint, typecheck and 2,219 tests passed there. Two smaller points:

- *Known limit.* With `STRAẞE.board.jsonl` taken (the capital sharp s), a board titled `Straße` gets `Straße.board.jsonl`. Windows keeps those as two files; macOS may treat them as one. Not fixed in the name rule: the server creates a board file only where none exists and takes the next number when one does (2b), which holds on every file system, and this slice has one board to a vault.
- Three images sharing eight characters, one file missing: the code is right (the first and the missing one count as missing, the third keeps its file), and no test would have noticed if it withheld the third too. A test is added.

2a is settled by the stopping rule.

**The small form of operations (rule 23).** A JSON list with one entry per operation, in order. An entry is the operation of Slice 1 unchanged, except a `set` that changes a long value: a field whose old and new values are both text, or both lists or objects, and whose change is shorter than the two values, leaves `set` and `was.set` and is given in `d`:

```json
{"op":"set","stack":"object","id":"t1","was":{},"d":{"text":["s",29999,29999,"o2r4vb",""," and five more words here"]}}
```

`d[field]` is `[kind, at, length, check, removed, inserted]`. `kind` is `"s"` for text; `"j"` for a list or object, cut as its JSON text with keys in alphabetical order; `"o"` for a list of ranges such as a text's `spans`, cut the same way with each `start` counted from the one before it and each `end` from its own `start` (so words typed in the middle of a long card change one range, not every range after it). `at` is where the change starts, never inside a two-unit character. `length` and `check` are the old text's length and a short hash of it, so a change is never applied to a value other than the one it was made on. `removed` is what was replaced and `inserted` what replaced it. `was` is always present. A removed record is kept whole, so any line can be taken back from the board after it alone. The small form is never larger than the list it stands for.

Measured: five words added to a 5,000-word card is 121 bytes (55,920 as a full operation), and 189 with headings, a list and bold runs (123,873). An hour of writing in a 2,000-word card, 1,200 saves, comes to about 0.4 MB of history.

### Settled while 2b's tests were written

Five places where the rules above left room. The tests of 2b hold the server to these.

1. **What makes a folder a vault (rule 2).** A folder that holds `boards/` or `.yuriful/` is a vault. So a vault that arrives on a second computer through a sync tool, with its boards and images and nothing else, starts without `--init`.
2. **Where the format number lives (rules 6 and 22b).** There is no file for the vault as a whole. Each board file carries its own format number (rule 7), and that is what travels. What one computer keeps under `.yuriful/local/<its name>/` carries a format number of its own there. Nothing is written in the vault outside `boards/`, `assets/`, `.yuriful/local/<computer>/` and the `.gitignore` of rule 6a.
3. **History lines chain (rules 20 and 22f).** A line's starting revision is always the finishing revision of the line before it, and the first line starts from nothing. So a gap in the chain always means a missing line. After a tool has changed only the line endings of a board file, the file's revision differs from the last line's and no line is written (rule 22f); the next save's line still starts from the last line's revision, since the board it started from is the same board.
4. **Clean-up of unused images does nothing in a vault and asks the server nothing** (rule 13). Today's store refuses a clean-up on a board from a newer build; the vault store has nothing to refuse. The editor ignores the outcome of a clean-up either way.
5. **A save that fails as "busy" may leave its new image behind** (rules 13, 15 and 17). Images are written first, so when the board file then cannot be replaced, the new image is already in `assets/`, used by no board. That is the first row of "A save cut short". "Nothing written" in rule 17 means the board file and the history; the retry finds the image there and does not write it again.

An image's name comes back as its file name, id included (`cover-3f2a9c1e.png`), as "Where the vault differs" says. The app shows that name only when an image will not decode, where it is the name to look for in `assets/`. *For a later slice:* anything that writes a loaded image into another vault must take the id off first, or the name gains a second one. *Corrected by the review of 2d:* the Layers panel shows the name always, so a loaded image's name is now its file's name without the id (rules N1 to N9 under "Review of 2d").

### Settled while 2b was built

What the server and the store agreed on, so that 2c can build on it. None of it is seen on the canvas.

**In the folder.** Beside `boards/` and `assets/`, each computer keeps under `.yuriful/local/<device name>/`:

- `state.json`: the format number of this local state and the device name. A newer format is refused.
- `token`: the access token of rule 28, kept across starts.
- `running.json`: the mark of rule 5 (process, host, port, when it started). It counts only when it was written on this host and its process is still alive and answering on its port; a mark left by a Yuriful that died does not block the next start, and another computer's mark never does.
- `history/<board name>.jsonl`: one line per change (rule 20), in the small form.
- `boards/<board file>`: this computer's own copy of the board as its history ends (rule 21). Only a shortcut: its hash is checked before it is used, and the history is replayed when it does not match.

`.yuriful/local/.gitignore` holds `*` (rule 6a). The temporary board file of rule 16 is written inside `boards/`, with a name that starts with a dot and names the device, and a stray one is removed at the next start on that device.

The folder under `.yuriful/local/` is named by the device name. Where a name given with `--device` is remembered (rule 22) is in the section on the command, below.

**Routes**, all under `/api/` and all behind rule 28:

| Route | Carries | Answers |
| --- | --- | --- |
| `GET /api/vault` | | the folder's name, this device, and the board's file, revision and state, or that there is none |
| `GET /api/board` | | empty; newer or unreadable, with the reason; or the file's text, its revision, and the file of each image the board names (none for an image that is missing) |
| `PUT /api/assets/<id>` | the image's name and type, the revision the save is made against, the ids of the images of the board being saved; then the bytes | the file it was stored as; conflict; or that it cannot be stored |
| `POST /api/save` | the revision it was made against, the revision it expects afterwards, and the operations in the small form or the whole file's text | saved; conflict; newer; "send the whole board" (rule 14a); missing images, by id; cannot be stored; busy (rule 17) |
| `GET /api/assets/<file>` | | the bytes, typed by extension and marked so that the browser never runs an image file as a page |

**A save, step by step:** the base is checked (rule 14); the board is built from the operations or the text and checked by its revision (rule 14a); every image it names must already have a file (rule 15); the temporary file is written and flushed; it is moved over the board, with the wait of rule 17; the history line is appended; this computer's copy is refreshed; the answer is sent. The rows of "A save cut short" are the stops between those steps.

**Choices where the rules left room,** each on the side of never losing work:

- **A lost answer (rule 19).** The tab keeps the revisions of saves it never heard back about and names them with its next save, which then carries the whole board. The server takes a save made against any of them.
- **A conflict says whether the board was changed outside Yuriful** or by another tab of this computer, so that 2c can word rules 34 and 35.
- **A history that cannot be read** is renamed beside itself (`.unreadable-<time>`) and a new one starts from an empty board; it is never deleted. A last line cut short by a stop is removed, and the save it belonged to is then recorded as rule 21 says.
- **A history line's author** for a save from the tab is this server's device, whatever the tab sent; the copy of rule 30 is recorded as Yuriful's own. Its time is the tab's when the tab gives one.
- **An image that cannot be given a file name of its own** (`imageIdPart` gives none, or the name is taken) is refused with a reason, and nothing is written.
- **Sizes.** A save of more than 64 MB and an image of more than 512 MB are refused with a plain answer.
- **The revision is worked out in the tab without waiting** (a small SHA-256 of its own, checked against Node's), which is what lets the closing save of 2c leave in time.
- **The guard of rule 28** also refuses a request the browser itself marks as coming from another site.
- **Code under `src/` may not reach for Node or for `server/`:** the linter refuses it, tests and test harnesses aside.

*Not verified:* macOS. Flushing a folder to disk and placing a new file only where none exists ran on Windows only.

### Review of 2b

GPT-6.2 Sol (xhigh) reviewed `1c1dea2d` in its own copy. Found sound: a stop at each of the five steps of a save and the restart after it; the 200 seeded history sequences; a partly written temporary file; a load and a stale image upload queued behind a save; hand-sent saves with wrong operations, wrong text and a base in `mine`; the 35 recorded cells that apply to a vault; lint, typecheck and 2,335 tests. Seven findings were reported as A and three as B.

**Fixed**

- **Adding an image could save another image's picture.** With a red image stored and a blue one added whose id shares its first eight characters, the save succeeded and both loaded as red; the blue bytes were dropped. The same happened when red had been taken off the board first. Rule: after a save that succeeds, every image the board names loads with exactly the bytes the tab supplied for that id; an image already held is never written twice; a new image's bytes are never dropped in favour of a file that belongs to another. The tab now sends each image new to it before the save, and the server takes an existing file for a new image only when no stored image owns it, no other image being saved fits it, and its name holds the whole id or its bytes are the bytes sent.
- **A save could replace a board that arrived after its revision check,** most likely when a sync tool held the board file while writing an arriving version and the save waited for it (rule 17). The revision is now checked again immediately before the move and before every retry; a file that changed refuses the save as a conflict, with the arriving bytes left as they are and written into the history.
- **A board file held so that it cannot even be read** failed a load with a server error and stopped Yuriful from starting. Reading now waits as the move does (two seconds); after that a load, a save and an image upload answer "busy" with nothing written, and a start succeeds and settles what a stop left behind at the first request that can read the file. New words for a load: "`<file>` is open in another program. Close it there, then Reload."
- Three small ones: a request whose `Referer` names another site is refused; a request whose target cannot be read is answered plainly and never thrown out of the handler; stray temporary files are matched to this device's exact name, so `naky` never removes `naky-laptop`'s.

**Recorded, not fixed**

- *Known limit.* A history line that could not be written while the board was (a full disk for that one write): the board is saved and acknowledged, and the next line covers both steps. A step of history is merged; no work is lost.
- *Known limit.* Two starts at the same instant can both take over the mark left by a Yuriful that was killed. The command's fixed port refuses the second in practice.
- *Known limit.* Every image read lists `assets/`, which is felt from about 20,000 kept files (500 images then take about four seconds to read). For the slice that tidies unused images.
- `assets/` being a link to another folder is followed. Dismissed: that is the owner's own layout, and the request carries the token.
- A hand-sent whole-board save can name another device in its first line. Dismissed: only a holder of the token can send it, and the store always names its own.

**Re-review of the fixes** (`7e026e24`, GPT-6.2 Sol, xhigh, in its own copy; lint, typecheck, build and 2,356 tests passed there).

- **The save that looks again before replacing the file: closed.** A change before the temporary file, after it, and during the wait of rule 17 was refused each time; the arriving bytes stayed, the temporary file went, and the history recorded the arrival and no line for the refused save. All five stops of "A save cut short" still behave as the grid says.
- **The held file: closed.** Load, vault information, save and image upload answer busy; a start succeeds while the file is held and settles the history at the first request that can read it; a hold released during a request lets it finish without the tab retrying.
- **What sending images first costs:** moving an item on a loaded board of 64 images sent one request and no image, also after a server restart and after a reload. A refused save left only its unused image and the retry sent none. A lost answer after an upload recovered on the next save.
- **The image fix: closed for adding an image beside one that shares its eight characters, in either order and across a restart. Not closed for three longer sequences,** each of which also needs two ids that share their first eight or nine characters: restoring a removed image by undo after the server was restarted and a colliding image was added and removed meanwhile; two tabs each uploading a different colliding image before either saves; and a store that saves without having loaded, beside a file no board uses any more. In each the save succeeded and one image loaded as the other.

**What is done about the image sequences: the collision is stopped where it starts (new rule 12b, built in 2c).** Patching one sequence at a time does not end: a file name holds part of an id, and whenever two ids share that part, some order of adding, removing and arriving can confuse them. And the chance does not stay small: images are never removed (rule 13), so at 1,000 kept files it is about 1 in 10,000 that some two share eight characters, at 5,000 about 1 in 300, at 20,000 about 1 in 20.

*Withdrawn on 3 December 2026: the owner chose the whole id in the file name instead (see "The whole id in an image’s name").* 12b. **No image made in a vault starts with eight characters another image there already uses.** When the board is loaded the server tells the tab which eight-character beginnings are taken by the files in `assets/`, used or not. When the tab makes the id of a new image it makes another until its first eight letters and digits are free of those and of every image the tab has added since. So in a vault filled by Yuriful, two files never share their eight characters, and none of the sequences above can start. The longer id part of rule 12 and the matching of "Review of 2a" stay as the net for ids made without that knowledge: an image added on another computer or in another tab at the same moment, and the first copy of a browser's board (rule 30), whose ids already exist.

- *Known limit.* For ids made without that knowledge and sharing eight characters, the three sequences above can still show one image as another. Two computers each adding such an image while apart end with two files of the same eight characters, which the matching gives to neither: both show as missing, never as each other.
- *Known limit.* A second board file that sorts before the open one and appears during a save: the save completes on the board it was made against, and the next load opens the other (rule 22g opens the first in name order until Slice 3 brings the board list).
- A held board file that is removed while a load waits for it answers "nothing here" for that one load. Dismissed: it needs a file deleted during the two seconds of a hold; the next load is right.

2b is settled by the stopping rule, with rule 12b carried into 2c.

**What changed for 2c:** `GET /api/vault` and `GET /api/board` can answer that the board is busy; the first save of a board with images sends each new image and then the save.

### The tab and the command (2c), fixed here so tests can be written from this document

**The command.** `npm run vault -- <folder> [--port <n>] [--device <name>] [--init]`.

1. When it is ready it prints one line to standard output that contains the address, `http://127.0.0.1:<port>`, and the folder's name. Nothing is printed before that line that contains `http://`. The port is 5173 unless `--port` gives another.
2. It refuses, starts nothing, prints the reason to standard error and exits with a code other than 0 when: no folder is given (it prints how to use it); the folder holds files and is not a vault (the line names `--init`, rule 2); the port is taken (the line names the port, rule 3); a Yuriful is already running on this folder on this computer (the line gives its address, rule 5).
3. It serves the app and the routes of 2b from that one address (rule 28), and gives the app's page the token as the cookie of rule 28 when the page itself is fetched.
4. Stopping it (Ctrl+C, or the process being ended) removes the running mark. A Yuriful that was killed leaves the mark, which does not block the next start (rule 5).
5. **The device name (rule 22).** Without `--device`, the name is the one remembered on this computer for this folder, or else the computer's own name in lower case without a trailing `.local`. `--device <name>` sets it and it is remembered: in `.yuriful/local/<computer's own name>.device`, a file named by the computer and not by the device, so two computers never write the same one.

**The app choosing where to save.** When it starts, the app asks its own address `GET /api/vault`.

6. An answer that says a vault is there: the app uses the vault (`HttpBoardStore`), and everything in rules 14 to 36 applies.
7. An answer that is not a vault's (the plain development server of `npm run dev` answers "not found"): the app uses the browser's storage, exactly as today.
8. No answer at all (the server stopped between the page and the question): the board is not opened from anywhere. The tab shows the read-only banner with "Can’t reach Yuriful. Reload to try again." This keeps a browser's own older board from opening, editable, in place of the vault's.

**The view (rules 26 and 27).** `src/persistence/viewStore.ts` keeps zoom and pan in the browser's own storage, one entry for each board id. In a vault, a save in which only the view changed sends nothing to the server (rule 18).

*Withdrawn (see "The whole id in an image’s name").* **A new image’s id (rule 12b).** `GET /api/board` also carries the eight-character beginnings taken by the files in `assets/`. The tab makes a new image’s id again until its first eight letters and digits are not among them, nor among the images it has added since it loaded. With the browser’s storage the same check runs against the images on the board.

**A pasted image's name (rule 12a).** An image that is pasted and arrives named exactly `image.png` has no name of its own: it is named `pastedImageName(board title, frame name or null)` plus `.png` at the moment it is pasted, wherever the board is saved. A pasted file that arrives with any other name, and every dropped or chosen file, keeps its name.

**In a real browser.** The tests start the command themselves on a temporary folder and a free port, wait for the line of point 1, and open the address it gives. They never use port 5173, the port of the other browser tests, or a folder of the owner's.

### Settled while 2c's tests were written

Answers to what the tests had to assume. The first two are met only by someone starting or stopping Yuriful from a program; the rest fix names.

- **A refusal changes nothing in the folder.** Each of the four refusals of point 2 leaves the folder exactly as it was: no `boards/`, `assets/` or `.yuriful/` is made, and a folder that did not exist is not created. The port is looked at before the folder is touched.
- **Stopping Yuriful from a program (point 4).** On Windows a program that started Yuriful cannot send it Ctrl+C. So when Yuriful's input is not a terminal, the Ctrl+C character (byte 3) arriving on that input stops it as Ctrl+C does, and the running mark is removed. Closing its terminal window stops it the same way. **The end of its input does not stop it:** started with no input at all, by a launcher or at sign-in, Yuriful keeps running. (The development server of `npm run dev` does stop when its input ends; the `vault` command must not.)
- **Where the header's words are.** The header's short label ("Saved to `<folder>`", "Can’t reach Yuriful", "Couldn’t save", "Not saving") is its visible text, and the sentence of "Words on screen" is its detail, where the header keeps a detail today.
- **Words that would be untrue with a vault.** A message that exists today and names "this device" or the browser's storage as the place of a save is worded for the vault the way the table does it (`<folder>` in place of "this device"). Each one changed is listed in the review record of 2c.
- **Closing straight after an edit (rule 36), as tested.** With the leave warning accepted, the edit is in the board file within two seconds, on a small board and on one of 400 items whose file is over 64 KB.
- **The file that remembers a device name (point 5)** is tested as: some file directly under `.yuriful/local/`, beside `.gitignore` and outside the device's own folder, and a later start without `--device` uses the remembered name.

*Withdrawn (see "The whole id in an image’s name").* **A new image’s id (rule 12b), fixed so its tests can be written.**

```ts
// src/model/vaultNames.ts
export function imageIdStart(id: string): string                 // the first eight letters and digits of an id, in lower case
export function imageFileStart(fileName: string): string | null  // the same for a file in assets/, from its id part; null when the name has none
export function newImageId(taken: ReadonlySet<string>, make?: () => string): string
                                                                 // makes an id (`newId` unless `make` is given) until `imageIdStart` of it is not in `taken`; changes nothing
// src/persistence/boardStore.ts
interface LoadedBoard { imageStarts?: readonly string[] }        // beginnings taken where the board is kept, beyond the board's own images
// src/persistence/vaultApi.ts: the `ok` answer of GET /api/board gains
starts: string[]                                                 // `imageFileStart` of every file in assets/ that has one, used by the board or not
```

The editor keeps one set for as long as the tab is open: `imageStarts` from the load, the beginning of every image the loaded board holds, and every image added since. The id of each new image is made with `newImageId` against that set and then added to it, wherever an image's id is made. Beginnings are compared without regard to upper and lower case, because Windows and macOS take two file names that differ only by case for one file. The browser's own store gives no `imageStarts`; the images on the board are the whole check there. A vault with no board yet does not report its files: an image file left in an otherwise empty vault is covered only by the net of rule 12.

### The whole id in an image’s name (the owner, 3 December 2026)

Briefed on rule 12b and on the alternatives, the owner chose the whole id in the file name: it makes two images sharing a beginning impossible instead of unlikely, for every way an image can arrive, and the length of the name does not matter to them. What they value in a name is the part before the id (rule 12a), which does not change. This replaces the eight characters of rule 12 and everything built on telling two beginnings apart. It is built as its own step, 2c-2, before the first copy (2d) writes the first real image file, so no vault ever holds a file in the older form.

**Rule 12, as it now reads.** An image is `assets/<name>-<id>.<ext>`: the name the image came in with, its whole id written as its letters and digits (32 of them for an id Yuriful makes), and an extension that follows its type.

1. **The whole id is in the name.** `imageFileName(asset)` writes every letter and digit of the id, in the order and the case they have in the id. Nothing else about a name changes: the name part, its cut at 60, the characters taken out, the extension, and the pasted names of rule 12a.
2. **A file is an image’s file only when its id part is exactly that id’s letters and digits.** The id part is still whatever follows the last `-` before the extension. A shorter or a longer id part fits nothing: `hero-ref-3f2a9c1e.png` is the file of an image whose whole id is `3f2a9c1e` and of no other. Upper and lower case must be as written.
3. **Renaming a file still works:** a file whose name was changed or deleted and whose id part was kept (`-3f2a9c1e4b7d4c2a9e1f0a6b5c8d7e2f.png`) is still found.
4. **Never a guess, as before.** Two files in `assets/` with the same id part give that image no file, and it counts as missing. Two images of one board whose ids have the same letters and digits are neither of them given the file. An id with no letter or digit has no file.
5. **An image whose file is already there is not written again** (rule 13), and its picture is the one the vault already holds. The server no longer compares bytes or weighs the board’s other images to decide whether an existing file may be taken: the whole id decides.
6. **An image that cannot have a file of its own is refused with a reason and nothing is written,** as in 2b: an id with no letter or digit; an id whose letters and digits are those of another image of the board being saved; a name the file system will not take (ids that differ only in upper and lower case on Windows and macOS, or an id made by hand that is too long for a file name).
7. **Nothing is read in the eight-character form.** No vault has been filled by a person yet, so there is no older form to keep reading.
8. **Rule 12b is withdrawn,** with everything fixed for it: `imageIdStart`, `imageFileStart`, `newImageId`, `LoadedBoard.imageStarts` and `starts` in the answer of `GET /api/board` are not part of Yuriful, and the editor makes an image’s id as it does today. `imageIdPart` goes too.

```ts
// src/model/vaultNames.ts, as it is after 2c-2
export function imageFileName(asset: { id: string; name: string; type: string }): string   // no second argument
export function idPartOf(fileName: string): string | null                                    // unchanged
export function findImageFile(id: string, fileNames: readonly string[]): string | null       // same signature, rule 2 above
export function findImageFiles(ids: Iterable<string>, fileNames: readonly string[]): Map<string, string | null>   // same signature, rules 2 and 4
```

**What this ends.** These no longer apply, and their tests are rewritten to the rules above: the paragraph on eight characters and longer id parts under "The pure parts (2a)"; "A file is found by its id part alone" as far as it speaks of a beginning; the known limit of "Review of 2a" about a deleted image’s file being taken for a later image; the fix of "Review of 2b" that weighed bytes and other images before taking an existing file; the three sequences of its re-review and both known limits written under rule 12b.

**What stays a known limit.** Ids made by hand that differ only in punctuation or only in upper and lower case cannot both have a file (rules 4 and 6). The app never makes such ids.

### Settled while 2c was built

What the command and the tab do where the rules left room. Each line says what it means for the person using Yuriful.

**Starting and stopping**

- **The order of a start:** the arguments are read; the folder is looked at without being touched; the port is taken; only then is the vault opened and anything created; the app is attached; the one ready line is printed (`Yuriful is running on <folder> at http://127.0.0.1:<port>`). So every refusal leaves the folder as it was.
- **The port counts as taken when anything answers on it over IPv4 or IPv6.** `npm run dev` may listen on either, and without this a vault could start beside it on the same port number.
- **It needs Node 20.19, 22.12 or newer** (what the development server needs) and says so in one line on an older Node. The command is TypeScript loaded through the development server's own loader, started by a small plain-JavaScript file, `server/vault.mjs`.
- **It keeps its own cache of the app's dependencies** (`node_modules/.vite-vault`), so starting a vault never disturbs a running `npm run dev`.
- **Hot reload is off in a vault** (one switch, `HOT_RELOAD` in `server/command.ts`; *the owner has been asked and may turn it on*). With it on, the page reloads by itself when Yuriful comes back after a stop; with unsaved edits the browser then asks whether to reload, and answering Reload loses an image added while Yuriful was stopped. Off, the tab stays as it is and saves by itself, as rule 29 says. The cost: a change to Yuriful's own code reaches an open vault tab only after a reload by hand. `npm run dev` keeps hot reload.
- *Trap for whoever upgrades the development server:* with hot reload off the command serves its own small stand-in for the server's browser client (`server/quietClient.ts`), because the real one reconnects and reloads the page even when told not to. If an upgrade makes the app's modules ask that client for something the stand-in lacks, the page will not load in a vault; every vault browser test fails at once when that happens.
- *Trap:* code the command loads cannot load another module later, while it runs (the loader is closed once the command has started). Nothing does.

**Where the board is kept**

- **The app asks once, as it starts.** A vault that answers but refuses the tab (the token cookie is missing) counts as no answer: the tab shows "Can’t reach Yuriful. Reload to try again.", and the reload sets the cookie again. The browser's own board is never opened in its place.
- **The view** is kept by the vault's store, in the browser's own storage under `yuriful.view.v1.<board id>`. The editor is not changed for it. With the browser's storage the view stays inside the board, as today.
- **A new vault writes nothing until the first edit, panning included** (but see rule S1 under "Second review of 2c" for the one exception, after a lost answer). The header says "Not saved yet" on a board nobody has touched; panning or zooming it shows "Unsaved changes" for a moment and then "Not saved yet" again, with nothing written (corrected after the review of 2c, which found the earlier wording untrue).

**Yuriful not running (rule 29)**

- The save is tried again by itself after 2, 4, 8, 16 and 30 seconds, then every 30. While those tries run the header stays on "Can’t reach Yuriful" and does not flicker to "Saving…".

**The closing save (rule 36)**

- It is made against the board the server will hold when it arrives: the board of the save already on its way when there is one (the server takes requests one at a time, and that one was sent first), otherwise the board last loaded or saved. If it arrives first it is refused and writes nothing; the leave warning was already shown, since a save on its way counts as unsaved.
- If the page stays open after all (a switch to another tab), the tab treats the closing save as one whose answer never came, so its next save finds it there and carries on (rule 19). The tab never goes read-only because of its own closing save.
- It is not sent for a board naming an image the vault does not hold yet (rule 36a), nor when it would be over 60,000 bytes.
- The ordinary save is still made as the page hides, as today. In the test browser that one also arrives, so the browser tests show that an edit made just before closing reaches the file, and a unit test holds the closing save to being marked for delivery after the page has gone.

**Words changed for a vault** (with the browser's storage every string is as before)

- "Saved to `<folder>`" and "Nothing on this board yet. Changes save automatically to `<folder>`."
- The notice "Couldn’t save to `<folder>`: …" where it said "to this device".
- A board file held by another program when the tab opens: "`<file>` is open in another program. Close it there, then Reload."
- Any other failure to open: "`<folder>` is unavailable (…). The board is read-only because changes could not be saved." where it said "Local storage is unavailable".
- "This board was changed outside Yuriful, so this tab stopped saving. …" and "Can’t reach Yuriful. Reload to try again."

**The tests**

- One existing browser test needed a wait: `e2e/links.spec.ts` read the page straight after a reload, having waited only for the browser's storage. The app now asks its one question before it opens a board, so the test's read came first eight times in ten. Nothing differs for a person; the test now waits for the card. Every other reload and visit in the existing tests (about 80) already waited on the app.
- The tests inside each vault browser file run one after another, so at most two Yuriful servers start at once in a full run.
- Broken on purpose by the coordinator, each caught: the fallback to the browser's board when there is no answer; the wording of an outside change; the end of input stopping Yuriful; the folder touched before the port is looked at; nothing sent as the page hides. Two breaks pass the rule tests and are caught by the implementer's own: only the closing save removed (the ordinary save on hide arrives in the test browser), and hot reload switched on (the rule test looks before the reload comes; the implementer's waits three seconds more).

*Not verified:* macOS; a real person closing a real Chrome window.

### Settled while 2c-2 was built

The whole id is in an image’s file name and decides whose file it is. Built by Opus from the rule tests Neon rewrote (86, unchanged by the implementer).

- **What a save of an image does now.** An id with no letter or digit is refused, and so is an id with the letters and digits of another image of the board being saved. If one file in `assets/` holds the whole id, that file is the image’s: nothing is written and the picture the vault holds stands. If two files hold it, the image is refused. Otherwise the file is written under `imageFileName(asset)`; a name the file system will not take is refused with a reason and nothing is left behind. The comparison of bytes and the weighing of the board’s other images are gone.
- **A load** matches whole ids only, so a deleted file makes its own image missing and no other.
- **"The same letters and digits as another image"** looks at the board being saved, as rule 6 says, not also at the board stored before it. Only ids made by hand can meet it.
- **A name the file system will not take** is recognised by the errors `ENAMETOOLONG`, `EINVAL` and `ENOENT` (Windows reports a name too long for it as the last). The person sees "Couldn’t save" with the reason instead of a server error.
- **The tab still sends every image new to it before the save that names it.** The server answers without writing when the file is already there.
- **`reducedId` is exported** from `src/model/vaultNames.ts` so that the server uses the same rule instead of a copy of it: one export more than the interface block above lists.
- **Broken on purpose by the coordinator, each caught:** only eight characters written (71 tests fail); a file taken for an id that merely begins with its id part (13); an image whose file is there written again (2). The implementer switched off each refusal of rule 6 in turn and each was caught.

*Known limit.* An id whose letters are not in Unicode form NFC would never find its own file, because a name is written in NFC. Yuriful’s own ids are hexadecimal.

*Not verified:* macOS, and so ids that differ only in upper and lower case being refused where the file system sees one name.

### Review of 2c

GPT-6.2 Sol (xhigh) used `02e36a37` in its own copy as a person would: Yuriful started on new and filled folders, boards edited, reloaded, closed and reopened, Yuriful stopped and started under an open tab, a board file held by another program, a large board. Lint, typecheck, unit tests and build passed there; the browser tests showed the one known failure.

**Fixed** (by Opus; the rules are stated here because the fix adds them)

- **A tab left open could save into another folder.** Yuriful was started on `Morning references`, its tab left open, Yuriful stopped and started on `Afternoon references` at the same address, and that address opened in a second tab. An edit in the first tab said "Saved to Morning references" and was written into `Afternoon references`.
  - **28a. A tab saves only into the folder it opened.** The answer to `GET /api/vault` carries a key for this folder on this computer, in a field named `vault`. The tab keeps the key it was given as it started for as long as the page lives. A reload asks again.
  - **28b. The key.** Two folders on one computer never have the same key, also when one is a copy of the other with its `.yuriful` folder. The same folder has the same key every time Yuriful starts on it, however its path was typed. The key is not the token and the token cannot be worked out from it. (`vaultKey` in `server/handler.ts`: made from the token and the folder’s real path, in lower case on Windows and macOS.)
  - **28c. Every request the tab’s store makes carries the key** in the header `X-Yuriful-Vault`: load, save, the closing save, an image read or upload. `GET /api/vault` is the one exception.
  - **28d. A request whose key is not this folder’s is refused before anything is read from the folder or written to it,** and before its body is read: status 409, `{ ok: false, error: 'other-vault', folder, detail }`. It is checked after the guard of rule 28. A request with no key header is answered as before (a script holding the token read it out of this folder).
  - **28e. To the tab, "another folder" is "Yuriful is not running" (rule 29).** Its edits are kept, the header says "Can’t reach Yuriful", it tries again by itself on the same schedule and saves by itself once Yuriful runs on its own folder again, with no reload. It never goes read-only for this. The header’s detail and the first notice say where Yuriful is: "Yuriful is running on `<other folder>` now. This tab’s changes will save when it runs on `<this folder>` again."
  - **28f. Nothing else changes:** with the browser’s own storage no key exists and no string differs.
  - *Found while building it:* browsers keep cookies per computer name, not per port, so the page of another folder replaced the first folder’s token cookie, and the first tab could never save again even with Yuriful back on its folder. **The token is therefore also set in a cookie named after the folder’s key** (`yuriful_token_<key>`), which another folder’s page does not replace; `yuriful_token` is set as before. One small cookie per folder opened in a browser profile.
  - **A refused token (401) in a vault tab counts as Yuriful not running** and is tried again: a tab whose folder is not the one running, and which never had the other folder’s page open, is refused that way. On its own folder this can only happen when the token file was replaced; the tab then says "Can’t reach Yuriful" until it is reloaded, where it said "Couldn’t save" with "Yuriful refused this tab (401)."
- **Closing the tab with a title typed but not confirmed lost the rename without a warning** (8 times of 8).
  - **L1. Leaving the page does to a focused field what leaving the field does.** The board title, a frame’s name and the font size each take or drop what was typed when the field loses focus. As the page is closed, reloaded or hidden, the focused one of them is blurred first, so its own blur code settles it (`src/editor/settleOnLeave.ts`; the fields carry the attribute `data-settle-on-leave`).
  - **L2. That happens before the page decides whether anything is unsaved,** so a typed title brings the leave warning and the saves made as the page hides carry it.
  - **L3. If the person stays,** what they typed is in the field and in the board, once. The field loses focus (the title and frame name fields are rebuilt when their value changes).
  - This holds with the browser’s own storage and with a vault. *Reported to the owner as theirs to change:* switching to another browser tab while typing in one of these fields now takes what was typed, as clicking elsewhere does; before, it stayed half typed and Esc could still drop it. A canvas text being edited is not part of this.

**Recorded, not fixed**

- *Asked of the owner.* Panning or zooming alone shows "Unsaved changes" for a moment and can bring the leave warning, in a vault as with the browser’s storage. Nothing is written to the vault and the view comes back. The alternative (in a vault the view is remembered as it changes and never counts as unsaved) touches the editor, the autosaver and the store. The sentence under "Settled while 2c was built" that said the header keeps "Not saved yet" was wrong about this and is corrected there.
- *Already settled* (point 5 of "Settled while 2b’s tests were written"): an image sent before a save that is then refused because another program holds the board file stays in `assets/`; the next save uses it.

**The tests of the fix.** `server/vaultKey.test.ts` (9), `server/otherVault.test.ts` (7), `e2e/vaultFolders.spec.ts` (the reported sequence on two real folders at one address), `e2e/leaveSettles.spec.ts` (9). Broken on purpose by the coordinator on the merged tree, each caught: the server not checking the key (5 unit tests); the store sending no key (5); no cookie named after the folder (the browser test stays on "Can’t reach Yuriful"); nothing settled on leave (all 9 browser tests). The implementer also broke: settling only on `beforeunload`, the marker off the frame name field, the key ignoring how the path is typed, a 401 not treated as not running, the store not reading the `other-vault` answer; each caught.

*Not verified:* macOS (the key’s handling of case, the cookies); a person closing a real Chrome window; two vaults running at once on two ports in one browser.

### Review of 2c-2

GPT-6.2 Sol (xhigh) reviewed `5bf78c59` in its own copy, first by using it: three dropped images (two with the same name) and one pasted each got a file with a 32-character id and kept picture and place through dragging, a reload and a restart. A file renamed with its id kept still showed; a file renamed so the id was lost, moved out, or copied so two files held one id made that one picture missing and the board read-only until the change was undone; a file holding only the first eight characters was never taken for the image. All eight rules were found held by code and tests. No fault in ordinary use.

**Fixed** (in the same round as the fixes of 2c)

- **A save the folder refuses because an image cannot have a file showed the wrong reason** (the sentence about a text that is too long). The person now reads the folder’s own sentence, in the header’s detail and in the notice; everything else about such a save is as before.
- **A test added, no code changed:** a board naming two images whose ids have the same letters and digits (`a-1`, `a1`) with one file `leaf-a1.png` loads neither (`server/vaultLoadTogether.test.ts`). Sol showed that looking each image up on its own passed every other test.

**Recorded, not fixed**

- *Known limit.* A file renamed to start with a dot (`.hidden-<id>.png`) counts as missing although its id is kept: files starting with a dot are not served. Yuriful never writes such a name, and renaming it back restores the picture. Older than this commit.
- *Known limit.* An image file removed from `assets/` while its tab is open is written again at the next edit, from the tab; the new name holds the id twice (`cover-<id>-<id>.png`) because the tab knows the image by its file name. It is found by its id as before. *No longer so since the review of 2d (N6):* the file is written again under its own name.
- *Known limit, confirmed:* an id made by hand whose letters are not in Unicode form NFC (see "Settled while 2c-2 was built").

Sol’s full browser run showed nine caption tests failing beside the known one while two other agents ran tests on the machine; all nine passed when run again alone (34 of 34).

### Second review of 2c

GPT-6.2 Sol (xhigh) reviewed `990ab9a0` in its own copy: the fixes of the first review again by hand, then the harder look. Found sound: the tab left open and another folder in eight variations (the other folder's page never opened, an image added meanwhile, close and reload in that state, two filled folders, two folders at once on two ports, the path typed differently, a copy with `.yuriful`); title, frame name and font size on close, reload and navigation in a vault, and settling a field while a drag, a crop or a text edit is open; a save interrupted after its temporary file and after its image; an outside edit and a sync-style replacement, never written over; two tabs on one folder; small and large closing saves; every refusal to start; the order of the checks in `server/handler.ts`, with no route reading or writing before them. Lint, typecheck, unit tests and build passed there; the browser tests showed the one known failure.

**Fixed** (by Opus, in a fresh checkout)

- **S1. "Saved" is only said of a board the folder holds (rules 14 and 19).** A title changed to B was written but its answer lost; the title was changed back; the tab said "Saved" showing the old title while the file held B. While a save this tab sent may have been written, the store no longer answers a save from memory: neither "only the view changed, send nothing" (rule 18) nor "a new vault writes nothing until the first edit". The save goes, with every such revision named and the whole board.
  - *What follows from it.* A new vault whose very first save was lost, with the board then taken back to untouched, gets a board file holding the empty board and says "Saved to `<folder>`": the tab cannot tell this from the case where the lost save was written. A board last saved by another computer, a lost save and a return to the loaded board writes the same board again in this build's form. Neither adds a history line.
- **S2. A tab never goes read-only because of its own saves, the closing save included (rules 19 and 36).** An ordinary save was written and its answer lost while the closing save made on top of it was written too; coming back, the tab said another tab had changed the board. The store now keeps one list of every revision the folder may hold because of this tab, ordinary and closing saves alike, in the order they were sent, and every save names all of them. An answered save forgets the ones sent before it.
- **S3. A save that fails because Yuriful cannot be reached is always tried again while anything is unsaved (rule 29).** An edit made during a slow save, whose own half second had already passed, left no try scheduled when that save failed. A retry is now skipped only while an edit's own timer is still waiting.
- **S4. A closing save is sent whenever rule 36 calls for one.** The memory of "already sent" (so that one hide heard twice sends once) is forgotten when a save succeeds or a save of another board is made.
- **S5. A board file that is gone is "changed outside Yuriful" (rules 34 and 35),** where the tab said "changed in another tab".

Tests: `src/persistence/vaultOwnSaves.test.ts` (S1, S2, S4, and S5 in the tab), `src/persistence/autosaveUnreachable.test.ts` (S3), `server/boardGone.test.ts` (S5), 28 in all, against the real server with answers dropped or held. Broken on purpose by the coordinator on the merged tree, each caught: S1 answered from memory (5 tests fail), a closing save not remembered (5), the old retry check (2), the closing memory never forgotten (3), a missing file not an outside change (3).

**Recorded, not fixed**

- *Known limit* (labelled A by the reviewer, dismissed by the coordinator and reported to the owner). With the browser's own storage, a title, frame name or font size typed and then left by accepting the browser's warning on a reload or a navigation may not be saved. The warning shows, which rule L2 added; whether the save made as the page goes finishes is, with the browser's storage, as it is for any other change made in the last moment. In a vault all three were saved.
- *Known limit* (labelled A by the reviewer, dismissed and reported likewise). A folder started again under another `--device` name: a tab left open from before cannot save until it is reloaded, because the token, and with it the folder's key, belongs to the device. Its message names the same folder twice. Its edits stay behind the leave warning. It takes a deliberate rename while a tab holds unsaved edits.
- *Known limit.* Two starts on one folder at the same instant, on two ports and under two device names, both succeed (see also "Review of 2b").
- *Known limit.* A copy of a folder made while Yuriful runs on it, `.yuriful` included, is refused as already running until the first one stops.
- *Known limit.* A closing save does not name the saves whose answers this tab lost, so after a lost answer it can be refused and write nothing; the ordinary save made as the page hides carries the board and the leave warning has been shown.

**Re-review of the second fix round.** Sol reviewed `c407228e` in its own copy. All five sequences (S1 to S5) are fixed, in Chromium against the real server; after a recovery a change of view sends nothing and the next edit sends one operation without the whole board; Retry and a hide leave one timer. Lint, typecheck, unit tests (2,432 passed, 4 skipped) and build passed there; of eight browser failures in the full run seven passed alone and the eighth is the known one.

It reported three further sequences, labelled A. The coordinator dismissed them as known limits and reported them to the owner, because none can be met on one computer: each needs a request held in transit for seconds while later requests overtake it, or a second writer producing a board byte for byte equal to one this tab sent. Yuriful answers on this machine only (rule 4), where requests arrive in the order they were sent, and the server takes them one at a time.

- *Known limit.* A tab whose save was lost names the revisions it sent; if another tab or program then writes a board with exactly the bytes of one of them, the tab's next save is accepted on top of it. The board written over is equal to the one this tab had sent, so nothing differing is lost.
- *Known limit.* A closing save delivered after a later ordinary save of the same tab (it was sent before it) is no longer among the revisions the tab names, and the tab can go read-only over it. Delivered in the order sent, it is refused and writes nothing, as "Settled while 2c was built" says. New with `c407228e`; the fix is to count an ordinary save as sent from the moment a closing save can be made against it, a few lines and one more review round, offered to the owner.
- *Known limit.* A closing save delivered seconds late, after the tab has come back, undone the change and saved, writes the undone change while the tab says "Saved". Older than `c407228e`.

### The first copy (2d), fixed here so tests can be written from this document

Rules 30 to 33a and the grid "The first copy" say what happens. This fixes the parts a test has to know. "The browser's board" is the board the browser's own storage holds at the address the vault is opened at; `http://127.0.0.1:5173` and `http://localhost:5173` are two addresses with two boards.

1. **When the tab looks.** The app has asked `GET /api/vault` and a vault has answered. Only when that answer says the vault has no board (`board: null`) does the tab look at the browser's storage, and it does so before it opens anything. When the vault has a board, in whatever state (readable, from a newer build, unreadable, held by another program), the browser's storage is not opened at all (rule 33).
2. **Looking changes nothing (rule 31).** The database keeps its version, its stores and every record, byte for byte. Where the browser holds no Yuriful database, none is made (in a browser that can list its databases). Nothing is upgraded, promoted or pruned.
3. **The browser holds no board:** a new, empty board, exactly as in a new vault opened in a new browser: nothing is written until the first edit, there is no notice and no mark.
4. **A complete board is copied.** Title, frames, texts and images with everything they carry, wires, appearance, and each image with its bytes, name and type. A milestone 1 board is written in the newest shape. Afterwards:
   - the vault holds one board file, named after the board's title (rule 11), and one file for each image the board uses, named by rule 12 from the image's stored name and id;
   - loading the vault gives a board equal to the browser's in everything but the view;
   - the history has exactly one line, with `author` `{ "kind": "yuriful", "why": "import" }` and `base` `null`;
   - the view the browser's board had (zoom and pan) is kept for this browser, so the person sees the board where they left it;
   - the tab is editable, the header says "Saved to `<folder>`", and the notice "Your board was copied to `<folder>`. The copy in this browser is unchanged." shows once. A reload shows no notice and copies nothing: the vault has a board now.
5. **A board that today opens read-only is not copied (rule 32).** Unreadable, from a newer build, with an image that is missing or will not decode, or storage held by another tab: the tab shows what it shows today for that board, read-only, with today's sentence for it (the ones the browser's storage gives, not the vault's). The vault's folder gets no board file, no image and no history, and no mark is written. A reload tries again.
6. **A copy that cannot be saved** (Yuriful stopped after answering, a file held by another program, an image the folder refuses): the browser's board is shown read-only with "Your board could not be copied to `<folder>`: `<reason>`. Nothing was changed. Reload to try again." No board file is written and no mark. An image that was already sent may stay in `assets/`; the next try uses it (point 5 of "Settled while 2b's tests were written").
7. **Two tabs open the empty vault at once.** One copy lands. The other is refused, and that tab then opens the vault's board, editable, by itself and without the notice. The vault holds one board, one history line and each image once.
8. **The mark (rule 33a).** The tab whose copy was acknowledged writes `yuriful.copied.v1` in the browser's local storage: `{ "folder": "<the vault folder's name>", "at": <milliseconds> }`. Nothing else writes it. When the app starts without a vault (`npm run dev`) at an address whose browser holds the mark and a board, the board opens read-only with "This board now lives in your vault `<folder>`. Start Yuriful on that folder to work on it.", and nothing is saved or pruned. A mark that cannot be read (not JSON, no folder name) counts as no mark. Without a mark the app works as today.
9. **Not copied:** the canvas preferences kept in the browser's local storage. They belong to the browser and apply at the same address as before.

```ts
// src/persistence/firstCopy.ts
export const COPIED_MARK_KEY = 'yuriful.copied.v1'
export interface CopiedMark { folder: string; at: number }
export function readCopiedMark(storage: Pick<Storage, 'getItem'>): CopiedMark | null   // null for anything unreadable
```

*Answered by the owner on 3 December 2026 (see "After the slice", 2f): the copy is made by itself only the first time; afterwards it is offered.* *As asked then: a second empty folder.* By rule 30 as written, every empty folder opened at this address in a browser that still holds its old board gets a copy of that board, the second folder as well as the first. Until the owner answers, no test is written for a browser that has already copied its board and then opens another empty folder.

**In a real browser.** The tests start the command on a temporary folder and a free port as in 2c. To put a board into the browser's storage at the vault's address they open a document there that is not the app (any address under it that does not serve the page, such as the answer of `/api/vault`), and seed from that page with the helpers of `e2e/helpers.ts`. For rule 33a a test stops Yuriful and starts the plain development server on the same port.

### Settled while 2d's tests were written

Neon wrote the tests of the first copy from this document (17 browser tests in `e2e/firstCopy.spec.ts` with `e2e/firstCopyHelpers.ts`, and unit tests of the mark in `src/persistence/firstCopy.rules.test.ts`); they are held uncommitted for the implementer, who may not change them. On the code before 2d, 7 browser tests pass (the new empty board, the four cells where the vault already has a board, and the plain development server without a mark or with an unreadable one) and 10 fail, as they should. What they had to assume, settled here:

- **The notice names the folder.** Rule 30 said "copied to Yuriful"; the words table and point 4 say "Your board was copied to `<folder>`. The copy in this browser is unchanged." The table is right, and rule 30 now reads the same.
- **The reason inside the copy-failed sentence** is given without its own full stop, so the sentence never shows two in a row. The tests check its fixed beginning and end and that a reason stands between them.
- **A mark is unreadable** also when `at` is missing or is not a finite number, and when the browser's storage cannot be read at all; each counts as no mark and nothing is thrown.
- **The notice of the copy** is shown in the existing notice area, like every other notice.
- **The copy-failed banner** is not required to carry a Reload button; the person reloads the page.
- **Storage held by another tab** is found out within the time today's store takes to say so (15 seconds by default); the test waits up to 30.
- **An image the browser stores but the board no longer uses** is not copied into the vault, and is not removed from the browser, also when the board later opens read-only under rule 33a.

### Settled while 2d was built

Built by Opus from the tests Neon wrote, which it did not change. `src/persistence/firstCopy.ts` holds the copy and the mark; `chooseStore` stays the one place where the store is chosen and now also says how the board opens; `server/` was not touched. The README, Expected behaviour, `AGENTS.md` and the engineering reference were brought up to the whole slice in the same commit (written by Neon from this document).

- **How it runs.** The browser's board is read the way the editor opens any board (`hydrateBoard`), through a view of the store that can neither save nor prune. A complete board goes into the vault as one save against an empty vault, with an entry from the empty board whose author is Yuriful. Then the mark is written, and the tab loads the board from the vault, so what is edited is exactly what the folder holds.
- **An untitled board with nothing on it in the browser counts as no board:** the vault opens new, with no notice and no mark.
- **The reasons inside the copy-failed sentence** are short forms without advice the sentence does not follow: "Can’t reach Yuriful", "Yuriful is running on `<folder>` now", "`<file>` is open in another program", otherwise the failure's own sentence without its full stop.
- **A copy refused because the vault holds a board by then** (another tab's copy, or a board from a newer build) opens the vault's board with whatever that board shows, and no notice.
- **Rule 33a, the cases the rule did not name.** With the mark and a board that today opens read-only (unreadable, an image missing), today's sentence stays, because it says why the board cannot be shown in full. With the mark and no board in the browser, the app works as today.
- **While the copy runs** the canvas shows its usual loading state; when another tab holds the browser's storage the wait is today's 15 seconds.
- **A failed copy leaves one unused view entry** (`yuriful.view.v1.<id>`) in the browser's local storage for each try.
- **A folder that holds only `assets/`** (neither `boards/` nor `.yuriful/`) needs `--init`, as any folder of other files does.
- **Broken on purpose by the coordinator on the merged tree, each caught:** a read-only board copied anyway (2 tests fail); the history line written as a person's (3); no mark written (4); the browser looked at although the vault has a board (6); the board of rule 33a left editable (1). The implementer also broke: the mark written before the save is acknowledged; a database created in a browser that had none; each caught, by unit and by browser tests.

*Known limit.* A copy that is written while its answer is lost (Yuriful stopped at that instant): the tab says the copy failed; a reload opens the vault's board without the notice, and the browser never gets the mark, so `npm run dev` later opens the browser's board editable as before.

*Known limit.* A browser that holds the mark, whose board storage was cleared while its settings were kept, and in which a new board is then made with `npm run dev`: that board opens read-only with the sentence of rule 33a at the next start, though it was never copied.

*Known limit.* In a browser that cannot list its databases, looking for a board creates an empty Yuriful database.

*Weak spot in a test.* The browser test of two tabs at once may be released by the first tab's own second request (in development the app mounts twice), so it does not always produce a real refusal; the race itself is pinned by a unit test with two stores on the real server.

*Not verified:* macOS; a real person's Chrome profile holding their real board. The owner's board at `http://127.0.0.1:5173` is first copied when the owner starts Yuriful on a folder at that address.

### Review of 2d

GPT-6.2 Sol (xhigh) reviewed `31b1d649` in its own copy, first as a person who has used `npm run dev` for a while and now wants the board in a folder. It built a board through the editor (two named frames, a wire, three images including a real clipboard paste, a crop and a rotation, a caption, a heading, a list, a changed appearance, a panned view at 80%) and compared the folder's copy with it item by item. Found sound: the copy and its view; the board file's and the images' names for a title and names with characters Windows refuses and with non-Latin letters; the images byte for byte; one history line by Yuriful; edits surviving a reload and a restart without a second notice; the browser's board read-only afterwards under `npm run dev`, unchanged by typing, pasting, dragging, deleting and undo; every cell of the grid "The first copy", the two tabs held at their save requests (one `200`, one `409`, one board, one history line, one notice); 22 images of 63.7 MB copied in 4.1 seconds, and a close, a reload or a stop in the middle followed by a clean second try. Lint, typecheck, unit tests and build passed there; the browser tests showed the one known failure and one timeout that passed alone.

**Fixed** (by Opus, in a fresh checkout)

- **An image's name on the board is its file's name without the id.** In a folder, `Train window.png` was listed in Layers under that name until the first reload, and as `Train window-3f2a9c1ee1c9a2f33f2a9c1ee1c9a2f3.png` from then on: the store gave a loaded image its file name, id included, and "Settled while 2b's tests were written" was wrong to say that name shows only when an image will not decode. Now (`imageNameOfFile` in `src/model/vaultNames.ts`, used by the store's `load`):
  - **N1.** The name is the file's name without the last `-` before the extension and what follows it; the extension stays as the file has it.
  - **N2.** A name a file name can hold in full is the same before and after a reload and a restart.
  - **N3.** A name a file name cannot hold in full comes back in the file's form: `光:影?*.png` as `光影.png`, a name over 60 characters cut. Rule 12 is unchanged.
  - **N4.** A file with nothing before the id gives `image.<ext>`. **N5.** A file renamed by hand that keeps its id gives its new name.
  - **N6.** Saving a loaded image again writes nothing new and never adds a second id: for a file Yuriful wrote, `imageFileName` of the loaded name is that file's name. This also settles the note "for a later slice" under 2b.
  - **N7.** What the first copy writes is unchanged. **N8.** Nothing changes with the browser's own storage. **N9.** Sentences that name an image for the person use this name.
  - Tests: `src/model/vaultNames.test.ts` (8), `src/persistence/vaultLoadedNames.test.ts` (5, on the real server, with two files renamed by hand), one browser test each in `e2e/vault.spec.ts` and `e2e/firstCopy.spec.ts`; the one existing expectation that had the id in a loaded name (`boardStoreContract.testkit.ts`) follows N1. Broken on purpose by the coordinator on the merged tree, each caught: the store giving the file name, id included (25 tests fail); no stand-in for an empty name (5); the first `-` ending the name instead of the last (14).
- **The README told a person moving a board to open the wrong address.** `npm run dev` prints `http://localhost:5173`, Yuriful on a folder prints `http://127.0.0.1:5173`, and the browser keeps a board for each; opening the printed one gave an empty board with no hint. The app follows rule 30; the README now says to open the address used before, and what to do after opening the other one.
- **Documents.** The README said the header changes when Yuriful stops; it changes at the tab's next save (rule 29). Expected behaviour said a database newer than version 3 opens read-only; it is version 4 since wires. Expected behaviour now names the case where looking creates a database.

**Recorded, not fixed**

- *Known limit* (labelled A by the reviewer, dismissed by the coordinator and reported to the owner). A copy is interrupted after an image was written, that file is damaged by hand without changing its name, and the copy is tried again: the server keeps a file that holds the id (settled in 2b: image files are never rewritten) and the tab shows the image it had already decoded, so the tab says "Saved to `<folder>`" and writes the mark; after a reload the board opens read-only with one image that could not be loaded, until the file is replaced. The browser's copy still holds the original. Stopping Yuriful cannot leave such a file: an image is written under another name and then renamed.
- *Known limit.* With the browser's local storage full, an acknowledged copy cannot write its mark; `npm run dev` later opens the browser's board editable.
- *Known limit.* The browser's storage cleared between listing its databases and opening one: an empty Yuriful database is created.
- *Known limit.* A name a file name cannot hold in full is shown as typed until the first reload and in the file's form afterwards (N3); after a first copy every image keeps its browser name until the first reload. A name without an extension gains one, and a `cover.png` that is really a JPEG comes back as `cover.jpg` (rule 12's extension). Keeping the name as typed would need it stored in the board file; left to the owner.
- *Left as it is.* "Yuriful could not send the image `<file>` (`<status>`)." names the file, id included: it is the file to look for in `assets/`.
- *By the rules, not a finding:* a folder that already has a board gives no hint about the board in the browser (rule 33).

**Re-review of the fix.** GPT-6.2 Sol (xhigh) reviewed `600c1347` in its own copy and found no fault of the first kind. By hand: images dropped, picked, replaced and pasted from the clipboard (a hyphenated name, Japanese letters, a screenshot pasted into the frame "Hero" as `moodboard-hero.png`) kept their names and tooltips across a reload and a restart; a long name took the file's cut form at the reload (N3); files renamed by hand gave `my cover.png` and `image.png`, and the next save left both alone; moving, cropping, deleting and undo after a reload; a duplicate and a paste gave three layers of one name on one file; a save under a second device name kept every image's name, bytes and time; the plain app kept the names in the browser's storage; the first copy at `localhost` and its reload left the folder as it was. `idPartOf` gave the parent commit's answer for 37,449 generated names. Lint, typecheck, unit tests and build passed there; the browser tests showed the known failure and three failures to start its copy's server that passed when run again.

Three statements in the documents were untrue and are corrected in the commit that closes 2d: the README still said an image file removed while its tab is open comes back with its id twice (it comes back under its own name, by N6; the known limit under "Review of 2c-2" is marked); the README tied "Can’t reach Yuriful" to the next edit (it is the next save that fails, which may already be on its way, rule 29); the README and Expected behaviour said no message shows the id (one sentence names the file, as recorded above).

- *Not fixed.* A file named `cover-.png`, with nothing after the `-`: no unit test tells `''` from `null` for its id part. An empty id part matches no image either way.
- *Not fixed.* "N saved images could not be loaded" gives a count and not the names (rule 24, as before this slice).

*Offered to the owner:* a line printed by the command for people moving a board from `localhost`; the name as typed kept in the board file.

### First run on macOS (`seoyeon`)

`e4db923c` was run on `seoyeon` (macOS 27.2.1, Node 22.23.5, npm 10.9.9, Git 2.39.5) in a scratch checkout with its own folder and browser profile, on ports 5180 to 5182, and reported to the owner, who passed the report on. No board of the owner's was touched.

**Worked, driven through a browser there:** a board kept in a folder, with a title, a text, two dropped images and one pasted through a browser paste event, saved and reloaded; images listed by name without the id; the files on disk and the per-device state under `.yuriful/local/` as expected; Yuriful stopped, the open board edited, Yuriful started again, and the edit saved by itself; a second start on the same folder refused with "Yuriful is already running"; a board kept in the browser copied into an empty folder at the same address, with the browser's board read-only afterwards.

**Checks there:** the vault and first-copy browser tests, 32 passed and 1 skipped (Windows only); `npm test`, 2,497 passed, 13 skipped, 2 failed. The 13 skipped are the 4 skipped everywhere and 9 that say "only Windows refuses to replace a file another program holds open" or the like.

**The two failures were the tests', not the app's.** Both in `src/persistence/vaultStore.contract.test.ts`: the contract's "storage held by something else / save" and the first rule 17 test. They held the board file with a second handle and expected the save to fail as busy. macOS lets a file be replaced while another program has it open, so the save went through and returned a revision, which is what rule 17 means by "on Windows". The run showed that for a second handle in the same process; what another program then reads through its old handle was not looked at, and a file Yuriful may not replace because of its permissions is still reported as busy on either system. Changed, tests only (by Opus): a stand-in for a held file (`fakeHoldByRefusingRename` in `src/persistence/vaultRules.testkit.ts`: replacing that one file fails with `EBUSY`, as Windows reports it, until released) now drives the contract's three "storage held by something else" cells and a copy of each rule 17 test on every system; the two rule 17 tests with a real second handle stay and run on Windows only. `npm test` on Windows: 104 files, 2,512 passed, 4 skipped. Broken on purpose, each caught: `isHeld` answering false (5 tests fail), the stand-in doing nothing (the two macOS failures return, word for word), `EBUSY` no longer counted as held (3). Run again on macOS at `63fdc8cd`, on `yoru` (Apple Silicon, macOS 27.2.1, Node 22.23.5, npm 10.9.9), in a clean scratch checkout: 104 files, 2,501 passed, 15 skipped, none failed. The 15 are the 4 skipped everywhere, the 9 Windows-only ones of the first run and the 2 rule 17 tests with a real second handle.

- *Left as they are.* `src/persistence/httpBoardStore.test.ts`, "rule 17: a held board file fails as busy, naming the file": off Windows it checks only that the image was written first. `server/vaultKey.test.ts` assumes a macOS volume that ignores case, which is the default.

**Review of the test change.** GPT-6.2 Sol (xhigh) reviewed `3fd836ec` in its own copy. Expected to pass on macOS: the test and the server build the board file's path from the same folder string and the same listed name, so a link such as `/var` to `/private/var`, upper and lower case and the Unicode form of the name cannot make them differ; nothing else in the three contract cells or the rule 17 tests leans on Windows once the rename is refused. The stand-in drives the real save, the retries and the busy answer: a server that gives up at the first refusal fails both half-second tests, and a busy answer that left a changed board, history or temporary file fails the fingerprint. The two Windows-only tests are the earlier ones word for word. Lint, typecheck and unit tests passed there (2,512 passed, 4 skipped).

- *Dismissed* (labelled A by the reviewer). The tests accept a wait of up to three and a half seconds, so the two seconds of rule 17 could become three unnoticed. The slack is deliberate, for a busy machine, and was there before this change; the title says "about three seconds".
- *Dismissed* (labelled A by the reviewer, not produced). If a test using the stand-in times out, its release may not run, and the stand-in's own test of putting `fs.renameSync` back can then fail too, in that file only. It adds one failure to a run that has already failed.
- *Corrected in the documents:* the README and Expected behaviour said the "is open in another program" messages are a Windows matter; the run showed only that a second open handle did not stop a save, and a permission error is reported the same way on every system. Rule 22h no longer calls a future run the first test.
- *Known limit, as before:* `server/vaultKey.test.ts` assumes a macOS volume that ignores case.

*Still not verified:* a folder carried between computers by a real sync tool; the physical clipboard on a Mac (the paste was a browser paste event); Safari; the app used by hand on `yoru` (only the unit tests ran there); a real person closing a real Chrome window.

### After the slice: two changes the owner asked for (3 December 2026)

Both were among the questions left open when the slice closed. The owner checked the rules and the worked examples below before anything was built. Built as two steps on this branch, the view first: **2e** (rules V1 to V7) and **2f** (rules O1 to O10). Also answered then, with no change: hot reload stays off in a folder; a folder that holds `boards/` starts without `--init`; the command prints only `127.0.0.1`; switching browser tabs keeps settling a half-typed title, frame name or font size; an image's name stays the file's name.

#### 2e. In a folder, the view is not a change to save

Today a pan or a zoom in a folder shows "Unsaved changes" for a moment, and can bring the leave warning inside that moment, although nothing is written to the folder (rule 18). The header is meant to say what the save state really is.

- **V1.** In a folder, changing the view alone never changes the words in the header and never brings the browser's leave warning. Changing the view is: panning, zooming, zoom to fit, jumping to a frame and coming back, the frame tour.
- **V2.** The view is still remembered for this browser and this board (rules 26 and 27). Change the view, close or reload the tab at once, open the board again: it opens at that view. Remembering it never asks the server anything and never writes to the folder.
- **V3.** A view change while an edit is unsaved changes nothing about that edit: the header keeps "Unsaved changes", and the save goes out when it would have without the view change (the half second is not started again).
- **V4.** A view change while Yuriful cannot be reached does not try a save and does not change "Can’t reach Yuriful"; the retries keep their own times (rule 29).
- **V5.** A new folder that has not been edited stays "Not saved yet" however the view changes, and nothing is written to it. Within the tab its view is kept and goes with the board at its first save; after a reload before any edit it opens at the default view.
- **V6.** A read-only tab does not remember a view, as today.
- **V7.** With the browser's own storage (`npm run dev`) nothing changes: the view is part of the stored board, a view change shows "Unsaved changes" until it is saved, and every existing test of that store and of the editor on it passes unchanged.

Fixed for the tests:

```ts
// src/persistence/boardStore.ts, on BoardStore
/**
 * Present only on a store that keeps the view outside the board (a vault). Remembers `view` for this
 * browser and the board this store has open, or will make at its first save. Never asks the server.
 */
saveView?(view: Viewport): void
```

The editor calls `saveView` where it marks the board unsaved today for a view change, when the store has it and the tab is not read-only; otherwise it does as today. `HttpBoardStore` has it; the browser's store does not. How often the browser's storage is written while a drag goes on is the implementer's choice, as long as V2 holds for a tab closed straight after the last change.

*Changes with this:* the known limit "Panning or zooming alone shows "Unsaved changes" for a moment" goes from the README and Expected behaviour for a folder, and stays for `npm run dev`. "Settled while 2c was built" recorded that moment as left as today; this replaces it.

#### 2f. A browser that has already copied its board offers the copy instead of making it

Rule 30 as written copied the browser's board into every empty folder opened at its address. After a month of work in the first folder, a second empty folder would have received the month-old board from the browser, presented as "Your board was copied". The owner chose: copy by itself only the first time; afterwards open the folder empty and offer the copy.

- **O1.** A browser without the mark of rule 33a behaves as before: the first empty folder gets its board by itself (rules 30 to 33).
- **O2.** A browser that holds the mark and opens a folder with no board gets a new, empty board, exactly as rule 30's "the browser holds no board": nothing is written until the first edit, the header says "Not saved yet". Nothing is copied by itself and the mark is not changed.
- **O3.** If that browser also holds a board at this address, a strip shows across the top of the canvas, where the read-only sentence sits: "This browser’s board was copied to `<folder>` on `<date>`." with a button "Copy it here too" and a button that closes the strip. `<folder>` and `<date>` are the mark's: the folder of the earlier copy and the day it was made, in this computer's time, as `3 December`, or `3 December 2026` when that is not this year. The board stays editable under it.
  - "Holds a board" is rule 30's: a board other than an untitled one with nothing on it. A board that cannot be read counts as held; pressing the button then gives its reason (O6).
  - The browser's storage is only read, here as everywhere (rule 31). With the mark and no Yuriful database, none is made and no strip shows.
- **O4.** Pressing "Copy it here too" makes the copy of rules 30 to 32, with everything they say: what is copied, the history line by Yuriful, the view, the browser's storage only read. Then the tab shows the copied board, editable, "Saved to `<folder>`", with the notice "Your board was copied to `<folder>`. The copy in this browser is unchanged." once, and no strip. The mark now names this folder and this time.
- **O5.** While the copy runs the button cannot be pressed again and the board cannot be edited.
- **O6.** A copy that cannot be made leaves the empty board as it was, editable, and the strip in place:
  - the browser's board is one that opens read-only today (unreadable, from a newer build, an image missing or not decodable, storage held by another tab): the notice is today's sentence for that board;
  - the copy cannot be saved: "Your board could not be copied to `<folder>`: `<reason>`." with the reasons of the first copy;
  - nothing was written to the folder but, at most, images already sent (as in the first copy), and the mark is unchanged.
- **O7.** Another tab's copy reaches the folder first: this tab opens the folder's board, without a notice, as in the first copy.
- **O8.** The strip goes at the first edit of the empty board, and does not come back in that tab. A view change is not an edit (V1). *The owner on this guess: adding something usually means you do not want the saved board here, so a coarse rule is right.* After a reload it shows again only while the folder still has no board.
- **O9.** Closing the strip hides it for this tab. A reload of a folder that still has no board shows it again.
- **O10.** A folder that has a board never shows the strip and never looks at the browser's storage (rule 33). Started without a folder, the browser's board is read-only with the sentence of rule 33a, naming the folder of the newest copy.

Worked examples, as checked by the owner. "Moodboard" was copied to `Yuriful` on 3 December.

| You do | You see |
| --- | --- |
| Start on the new empty folder `Album-review` | An empty untitled board, the strip, "Not saved yet" |
| Press "Copy it here too" | Moodboard as it was on 3 December, editable, "Saved to Album-review" |
| Close the strip, then reload | The empty board, the strip again |
| Drop one image, then look for the strip | Gone: the folder has a board of its own |
| Pan and zoom around the empty board | The strip is still there |
| Press the button while Yuriful is stopped | The empty board stays, "Your board could not be copied to Album-review: Can’t reach Yuriful.", the strip stays |
| Press the button when the browser's board has a missing image | The empty board stays, with that board's usual sentence; nothing is copied |
| Open `Album-review` in two tabs and press in both | One copy lands; the other tab opens that board; no second copy |
| Start on `Yuriful` again, which has its board | Its board, no strip, as before |
| Start on a new empty folder in another browser that never had a board | An empty board, no strip |

Fixed for the tests:

```ts
// src/persistence/firstCopy.ts
/** O3: the sentence of the strip. `now` decides whether the year is shown. */
export function copyOfferMessage(mark: CopiedMark, now: number): string
/** O6: the copy asked for by the button could not be saved. `reason` has no full stop of its own. */
export const copyOfferFailedMessage = (folder: string, reason: string): string =>
  `Your board could not be copied to ${folder}: ${reason}.`
/** What the strip offers: its sentence, and the copy of rules 30 to 32 made when the button is pressed. */
export interface CopyOffer { message: string; copy(): Promise<FirstCopyOutcome> }
export type BoardOpening = { kind: 'load'; notice?: string; offer?: CopyOffer } | /* blocked, as before */
```

`chooseStore`, for a vault that answered `board: null`: without a mark, the opening is the first copy as before; with a mark, the opening resolves to `{ kind: 'load' }`, with `offer` when the browser holds a board, and nothing has been asked of the vault's store by then. `offer.copy()` is `firstCopy` with the same options, so its outcomes are the ones the tests of 2d know; `blocked` from a save that failed carries `copyOfferFailedMessage` here. On the page the strip is `data-testid="copy-offer"` with `role="status"`; its buttons are named "Copy it here too" and "Close". How the tab comes to show the copied board (loading it in place, or reloading the page and showing the notice afterwards) is the implementer's choice; the tests look at what is on the screen and in the folder.

*Changes with this:* rule 30's "the first time" now holds per browser and address, not per folder; the question "a second empty folder" under "The first copy (2d)" is answered. The README's and Expected behaviour's sections on the first copy say so.

#### Settled while the tests of 2e and 2f were written

Written by Neon from this document, in two checkouts, before any code: for 2e `src/persistence/vaultSaveView.rules.test.ts` (12), `src/editor/Editor.viewNotAChange.rules.test.ts` (17) and `e2e/vaultViewNotAChange.spec.ts` (9); for 2f `src/persistence/copyOffer.rules.test.ts` (42) and `e2e/copyOffer.spec.ts` (14). Run by the coordinator on the code before 2f: 28 of the 42 and 12 of the 14 fail, as they should; the ones that pass are the first copy without a mark, the folder that has a board, and the browser that holds none. Neither found an existing test whose expectation the rules contradict. What they had to assume is settled as they assumed it:

- **2e. A save still records the view it is given** (as rule 26 has it), so a save after `saveView` keeps the view of the board being saved, which is the editor's current one. `HttpBoardStore` always has `saveView`; on `BoardStore` it is optional.
- **2e. The frame tour does not change the canvas's view** (it shows its frames in a panel of its own), so V1 for it means: the header's words stay, nothing is saved, no leave warning. `saveView` need not be called.
- **2e. V1 holds in every save state,** "Couldn’t save" included: a view change there starts no save and leaves the words as they are.
- **2f. `copy()` called twice at once makes one copy,** and both calls get its outcome. After an outcome that left the strip in place (O6), `copy()` tries again.
- **2f. While the copy runs (O5)** the strip stays, with "Copy it here too" disabled; the board title and the toolbar's adding tools are disabled, and clicks and keys on the canvas change nothing.

#### Settled while 2e was built

Opus built 2e from Neon's tests in its own checkout; the coordinator merged it and ran the checks on the merged tree. The whole change to the app is one branch in `Editor.setViewport` (a store with `saveView` is told the view, when the tab is not read-only, and the board is not marked unsaved; a store without it is marked unsaved as before) and `HttpBoardStore.saveView`.

- **The view is written at every change,** not at the end of a drag: one small write to the browser's local storage per pan or zoom step, under the open board's id, or under the id a new folder's first board will be given. It is the simplest thing that keeps V2 for a tab closed straight after the last change, and the write is of a few dozen bytes.
- **Three of the browser tests were wrong and were corrected by the implementer,** each with its reason; no rule changed. The checks that no leave warning comes looked before the page had finished closing, so a warning arriving a moment later would have gone unseen: they now wait for the page to close. The check of V7 that a warning does come now waits for it. The check of V6 measured how far the canvas had moved from a point taken before the zoom.
- **Seen and left, none of them a rule above:**
  - A new folder that is panned and never edited leaves one small unused entry in the browser's local storage for each time the page was loaded and panned. Nothing reads it again.
  - Two tabs on one board share one remembered view in a browser: the one that panned last decides where the next tab opens. This was so before, when each tab's save wrote it.
  - The "Saved" time in the header's detail no longer moves on a pan, since a pan is no longer a save.

**Checks on the merged tree:** lint, typecheck and build clean; `npm test` 106 files, 2,541 passed, 4 skipped; browser tests 801, of which 800 passed and the one known failure at `e2e/interleaving.spec.ts:833`. The new tests: `src/persistence/vaultSaveView.rules.test.ts` (12), `src/editor/Editor.viewNotAChange.rules.test.ts` (17), `e2e/vaultViewNotAChange.spec.ts` (9). Broken on purpose by the coordinator on the merged tree, each caught: a view change also marking the board unsaved (10 unit tests and 7 browser tests fail); `saveView` remembering nothing (5 and 3); a read-only tab remembering its view (3 and 1).

#### Review of 2e

Sol (GPT-6.2 Sol, through the Codex CLI) reviewed `82d999ec` by using the app in a real Chromium on Windows, from its own copy, with Yuriful started by hand on temporary folders. It did not rerun the suites.

What it tried and found as the rules say: on a saved board, dragging the canvas with the space bar and with the middle button, zooming with the wheel and both buttons, zoom to fit, jumping to a frame and back, and the frame tour, each leaving the header at "Saved to…", sending no save, leaving the board and history files byte for byte, and bringing no leave warning; a reload straight after a pan; Duplicate empty panning to its new frame and saving it as one step; an edit's save going out after about half a second with or without a pan in between (516 and 511 milliseconds); a drag to the edge panning the canvas, then one save of the move; panning while Yuriful was stopped (retries after about 2, 4 and 8 seconds, the edit and the view both there after the restart); panning under "Couldn’t save" with the board file held open; a tab made read-only by another tab's save; a new folder panned before and during its first save; the first copy carrying the browser's view; and `npm run dev` unchanged. It found no edit that had depended on a pan to be saved.

One finding, labelled A, in the documents only:

1. **The README promised more than rule V5 gives.** It said a tab closed right after a pan opens where you left it, with no exception. A new folder panned and closed before its first edit opens at the default view, as V5 says. *Fixed in the documents:* the README and Expected behaviour now say that the view is remembered once the board has been saved to the folder, and that a new folder reopened before its first edit opens at the default view. No app change.

Not tried: other browser engines; a person closing a real window by hand.

**The check of the corrected sentences.** Sol read `371f0fd4` against the code, without running anything. The README's sentence matches V5. Three findings, in the documents only, settled in one further documents-only commit that is not reviewed again:

1. (A) Expected behaviour said a new vault opens at the default view when reloaded "before its first save". V5 says before any edit: pan, add a frame and reload within the half second, and the closing save makes the board, which then opens at the panned view. *Corrected to "before any edit".*
2. (B) The same sentence suggested the view written for a new vault disappears with the tab. It stays in the browser's storage, unread, as "Settled while 2e was built" already records. *Corrected.*
3. (B) A browser whose local storage is blocked or full does not remember the view, and nothing says so. This was so before 2e. *Recorded under Known limits in the README and in Expected behaviour; no change to the app.*

#### Settled while 2f was built

Opus built 2f from Neon's tests in its own checkout, on the reviewed 2e; the coordinator merged it and ran the checks on the merged tree. `firstCopy` is now two steps, looking at the browser's board (`lookAtBrowser`, read-only, shared) and saving it; `offerCopy` is the first step alone, and its `copy()` is `firstCopy` with the strip's failure sentence. No rule is written twice. The editor keeps the offer, shows the strip from `EditorState.copyOffer`, and treats a board whose copy is running like a read-only one (`boardLocked`).

Left to the implementer by the plan, and what was chosen:

- **The copied board shows in the same tab,** without a reload: the editor opens its board again from the folder, so what is edited is what the folder holds, and the notice needs no carrying across a reload.
- **Whether the browser holds a board is decided when the page loads,** by reading it the way the copy does, without decoding an image. A board that would open read-only counts as held (O3). Each load of an empty folder in a browser with the mark therefore reads the stored board, images included, once.
- **While the copy runs** "Close" is disabled as well as "Copy it here too"; so are the title, Appearance, the adding tools, the empty board's two buttons and the layer list. An image dropped or pasted then is not added and nothing is said. A tool key falls back to the hand, and the tool chosen before comes back afterwards.
- **A copy that could not be made says why in the usual notice** (an error notice, ten seconds), not in a banner, since the board stays editable.
- **"The first edit" (O8) is the moment the header would say "Unsaved changes".** Typing a title is an edit.
- **The strip's look:** the box and place of the read-only sentence, on the board's neutral surface instead of amber, with an accent outline on "Copy it here too". No words beyond the plan's.
- **The browser's board emptied between the page's load and the press:** the strip goes and nothing is said.

One test was wrong and was corrected: the check of O5 in `e2e/copyOffer.spec.ts` released the save it was holding and removed its route in the same breath, and the removal passed the request on before the handler did, which then failed with "Route is already handled". The removal now waits until the copy has finished. Nothing it checks changed, and it still fails when the board is left editable during the copy.

Seen and left, each recorded under Known limits in the README:

- **A title half typed, then "Copy it here too".** The title is settled first (rules L1 to L3), which is an edit, so the strip goes (O8) and nothing is copied.
- **Yuriful stops at the moment the copy is written.** As in the first copy, the tab says the copy failed although the folder holds the board. The strip stays; pressing again finishes the copy, with its notice and the mark (see "Review of 2f", findings 3 and 4, for this and for an edit made instead).
- **Two tabs on one empty folder, a copy made in one.** The other keeps its empty board and strip until it is reloaded or its button is pressed (O7); an edit made there first turns it read-only with Reload, as for any tab whose board was changed elsewhere.
- **The browser's storage held by another tab:** the page waits up to fifteen seconds before the empty board shows, as the first copy does.

**Checks on the merged tree:** lint, typecheck and build clean; `npm test` 107 files, 2,583 passed, 4 skipped; browser tests 815, of which 814 passed and the one known failure at `e2e/interleaving.spec.ts:833`. The new tests: `src/persistence/copyOffer.rules.test.ts` (42), `e2e/copyOffer.spec.ts` (14). Broken on purpose by the coordinator on the merged tree, each caught: a browser with the mark still copying by itself (21 unit tests, and the first row of the table); the strip staying after the first edit (2 browser tests); the board editable while the copy runs (1). The implementer also broke: the button's copy leaving the mark unchanged (7 unit, 4 browser); a failed copy taking the strip away (2 browser); each caught. The unit file tests the store's side only, so what the strip does on the page is held by the browser tests alone.

#### Review of 2f

Sol (GPT-6.2 Sol, through the Codex CLI) reviewed `717be7eb` by using the app in a real Chromium on Windows, from its own copy: a board made with the plain development server (two frames, three notes, three images, a wire, a panned view at 125%), then Yuriful started by hand on one temporary folder after another at the same address. It did not rerun the suites.

What it tried and found as the rules say: the first copy by itself into folder A; work in A; a second empty folder B opening empty, "Not saved yet", `boards/` empty, the strip naming A and the day; "Copy it here too" bringing the browser's board (not A's newer one) with its view, every image byte for byte, one history line by Yuriful, the notice, the mark now naming B, the browser's storage untouched; an edit after it saving and coming back after a reload; a third folder naming B; with the save held, both buttons, the title, Appearance and the adding tools disabled, and clicks, typing, tool keys, undo, a dropped image and a paste changing nothing; pressing with Yuriful stopped, with an image's bytes gone from the browser, and with `boards/` blocked, each leaving the empty board editable, the strip and the mark as they were and no board file, and a second press working once the cause was gone; the strip staying through pan and zoom, hidden by Close until a reload, gone at a note, a title, a frame, a pasted image and a dropped image, and still gone after Undo; two tabs pressing at once giving one copy; a tab pressing after another tab had saved work of its own opening that work without writing over it; a mark with no database, a mark with an untitled empty board, and a browser with neither, each opening empty without a strip; a mark from an earlier year showing `22 May 2025`; a folder with a board never touching the browser's storage; the first copy for a browser without the mark exactly as before.

Findings, with what was done about each:

1. **The strip showed over a board loaded from the folder** (labelled A). A second tab opened while the folder was empty, its board load held back; the first tab copied; the second tab then showed the copied board, "Saved to…", with the strip still across the top. Pressing it there did nothing but take it away. It needs the second tab's load to be under way at the moment the first tab's copy lands, so it is an unusual sequence, but it contradicts O10 outright and the fix is one condition. *Fixed:* the strip shows only when the folder's own load came back with no board.
2. **A very long folder name pushed both buttons out of the window** (B). The earlier copy's folder had 162 characters without a space. *Fixed:* the sentence wraps inside the strip.
3. **Yuriful stopped at the instant the offered copy was written, then the empty board was edited** (labelled A; dismissed, known limit). The tab had said the copy failed and stayed on its empty board with the strip. After a restart, adding a note saved the empty board with that note over the copy that had landed unseen. *Dismissed:* it needs Yuriful to stop in the few milliseconds between writing the board and answering; what ends up in the folder is what the tab shows and says it saved; the board that was copied is unchanged in the browser, and the folder's history keeps the copy's line. Recorded under Known limits. Put to the owner on 6 December 2026 with the alternative (refuse that save and turn the tab read-only); the owner kept it a known limit.
4. **The same instant, then the button pressed again** (B; documents corrected). The copy is finished: the tab shows the copied board with its notice and the mark names this folder. "Settled while 2f was built" and the README had said the folder's board opens without a notice and the mark stays; both now say what happens.
5. **An image picked on the empty board that is still being read when the button is pressed** (B; dismissed). Read during the copy, it is dropped with a message that the board became read-only; read after it, it lands on the copied board. *Dismissed:* reading an image takes a moment, and pressing the button inside that moment is an unusual sequence; nothing stored is harmed.
6. **A copy made with the button while the browser's local storage is full** (B; documents corrected). The copy succeeds; the mark cannot be rewritten, so `npm run dev` goes on naming the earlier folder. The README's sentence covered only the first copy.

Not tried: a board file held by a real program during the offered copy; storage a browser cannot list; other browser engines.

**The fixes** (by Opus, in the commit that carries this record). For finding 1, `Editor.openBoard` keeps the offer only when the folder's own load came back empty. For finding 2, the sentence of the banner may shrink and break anywhere (`.readonly-banner > span`, shared with the read-only sentence, which looks the same as before for a sentence of ordinary words: the implementer compared 24 renderings, pixel for pixel). Tests: two cases in `src/editor/Editor.firstCopy.test.ts`, and two browser tests in `e2e/copyOffer.spec.ts` (the reviewer's two tabs with the second tab's load held; a folder name of 160 characters without a break at 1,320 and 720 pixels wide). Checks on the merged tree: lint, typecheck and build clean; `npm test` 107 files, 2,585 passed, 4 skipped; browser tests 817, of which 816 passed and the one known failure. With each fix taken out by the coordinator its tests fail (one unit test and one browser test for the first, one browser test for the second). The browser test of the second measures boxes, so it would not notice the name being painted over the buttons if only the breaking were removed and the shrinking kept; left as it is.

**The adversarial review.** Sol then reviewed `717be7eb` and `169ff63e` together, trying to make the step do harm: 22 scenarios of its own in a real Chromium (Edge) on Windows, from its own copy, and a script against the mark's reading. It did not rerun the suites.

What it attacked and found holding: both fixes (no strip when a held load comes back with another tab's copy; a 160-character name and both buttons in view at 720 and 1,320 pixels; the read-only sentence and its Reload unchanged). Presses in two tabs at once gave one board, one history line and one set of images. Ordinary saves racing the copy in both orders, the closing save included, never silently replaced the other tab's work: the losing tab kept its edit on screen with the usual warning. The board stayed locked for as long as the copy ran and came free after a copy, a refusal, a board file held by a real program, and the browser's board disappearing. After the copy the view was the copied one, Undo and Redo were empty, and the next edit was saved onto the copied revision. The browser's storage was unchanged for a milestone 1 board and for a board from a newer build. A page restored by the back button kept a closed strip closed. A reload in the middle of a copy opened the board that had landed, once. The first copy for a browser without the mark was as before.

Its findings, none of which a person meets in ordinary use and none of which loses work; all dismissed, with the reason:

1. (labelled A) **An image replaced by hand in `assets/` under the same name, with the board file moved away, then the copy made again:** the tab shows the browser's image until a reload shows the folder's. *Dismissed:* it needs two changes made by hand in the folder between two copies. Rule 13 keeps the file that is there, as for the damaged file already under Known limits; the sentence there now covers a replaced one.
2. (labelled A) **Yuriful stopped between acknowledging the copy and the tab loading it:** the tab is read-only on an untitled board with "Can’t reach Yuriful. Reload to try again." beside the copy's notice. The folder holds the board and the mark names it; a reload once Yuriful runs opens it. *Dismissed:* a window of milliseconds, nothing lost, and the banner says what to do. Recorded under Known limits.
3. (B) **The new board file moved away by hand before the tab loads it:** an empty editable board under the copy's notice. *Dismissed:* a change by hand inside the same window.
4. (B) **A folder whose board is moved away by hand between the page's first question and its load:** no strip until a reload. *Dismissed:* the same.
5. (B) **The answer to a copy held back across a restart onto another folder and a copy there:** the mark ends naming the earlier folder. *Dismissed:* an answer held for as long as a restart takes does not happen on this computer's own address.
6. (B) **A copy that failed in one tab, made in another, then pressed again in the first within ten seconds:** the folder's board opens with the first failure's notice still showing until its time is up. *Dismissed:* two tabs, a failure and ten seconds; the notice goes by itself.
7. (B) **A mark written by hand:** a time beyond what a date can hold shows "NaN undefined NaN"; a folder name of 20,000 characters pushes the buttons far down. *Dismissed:* Yuriful writes the mark itself and never writes these.

With that the step meets the stopping rule: no fault a person would meet in ordinary use, and nothing that loses work, crashes or leaves a board unsavable.

### Second run on macOS (`seoyeon`): steps 2e and 2f (6 December 2026)

GPT-6.2 Sol (xhigh) ran `fe29ca96` on `seoyeon` (macOS 27.2.1, Apple M3, Node 22.23.5, npm 10.9.9, Git 2.39.5) in a copy of its own under the temporary folder, on ports 5180 to 5189, with Google Chrome 158 driven by Playwright. No board or browser profile of the owner's was touched.

**By hand in the browser, all as the rules say.** 2e: a drag of the canvas, a trackpad pinch (wheel events with `ctrlKey`), a two-finger scroll, both zoom buttons and zoom to fit each changed the view, left the header at "Saved to …", sent no save, left `boards/` and the history byte for byte as they were and raised no leave warning; a reload 12 ms after a pan opened on that view; a pan 218 ms after a title edit kept "Unsaved changes", one save went out at 517 ms, and the reload had the title and the view; an untouched folder stayed "Not saved yet", wrote nothing and reopened at the default view. 2f: the first folder was copied by itself with the notice; the second opened empty with the strip; "Copy it here too" brought the board and the image's exact bytes, wrote one history line and changed the mark; "Close" hid the strip until a reload; a first edit removed it for the life of the tab; a pan or zoom left it; the date read `6 December`, and `22 May 2025` for a mark of an earlier year. A folder named with upper and lower case, spaces and an accented letter, in either Unicode form, was shown as typed. With a 160-character name both buttons stayed in view at 1,320 and 720 pixels.

**Checks there:** `npm test`, 107 files, 2,572 passed, 15 skipped (the 4 skipped everywhere and 11 that are Windows only), 2 failed; the browser tests that touch folders, 59 passed, 1 skipped (Windows only), 1 failed.

**The three failures were the tests'.** In each the reviewer checked by hand that the app did what the rule says. `server/otherVault.test.ts`, "the tab retries and saves when its own folder returns", looked for the next timer while the retry's request was still on its way (3 of 3 runs). `e2e/vaultViewNotAChange.spec.ts`, rule V6, measured a pan before the scene was drawn at the new zoom (4 of 4 runs). `server/handler.test.ts`, "oversized save or image returns 413", found its pipe broken once in six runs, because the server answers and closes before it has read the whole request. Sent to Opus as a change to the tests only.

**One finding in the app** (labelled B). With `boards/` made unwritable, "Copy it here too" said "Your board could not be copied to …: Can’t reach Yuriful." The server had answered that it was not allowed to write, and the tab takes any unexpected failure of the server for Yuriful not running. Read in the code, the same holds for every save into a folder Yuriful cannot write to, on every system, and for a full disk: "Can’t reach Yuriful", tried again without end, although nothing is lost. Dismissed at first as a known limit and put to the owner with the alternative; **the owner chose the alternative on 6 December 2026: say what is wrong.** It is step 2g below.

*Not verified there:* a trackpad moved by a hand, and a real window closed by a person (the run was through the shell).

### After the Mac check: a folder Yuriful cannot write to (step 2g)

Today a save that the folder cannot take, because Yuriful has no permission there or the disk is full, shows "Can’t reach Yuriful" and is tried again every few seconds for as long as the tab is open. Nothing is lost, and nothing tells the person what to put right. From this step the tab says what stopped the save and waits for Retry, as it already does for a board file that another program holds (rule 17).

W1. **A write the folder refuses is answered as that, with nothing of the board written.** When the server cannot create or write a file it needs for a save or an image (the temporary board file of rule 16, an image file, a folder it has to make), it answers with what stopped it. The board file is the one it was before. No temporary file is left behind. An image written before the failure may stay, as in rule 15.
W2. **Three reasons are told apart,** by the code the operating system gives:
    - *no permission:* `EACCES`, `EPERM` or `EROFS`;
    - *disk full:* `ENOSPC` or `EDQUOT`;
    - *another failure to write:* any other code from the file system.
W3. **The step of rule 16 that moves the new board over the old one is not changed by this.** A refusal there is rule 17 as before: retried for two seconds, then "is open in another program". So is the known limit that goes with it: a board file Yuriful may not replace because of its own permissions is still reported that way.
W4. **The tab shows "Couldn’t save" with the reason and Retry,** exactly the state of rule 17: the board stays editable, the edit stays in the tab, nothing is tried again by itself, Retry tries at once, and leaving the tab raises the browser's leave warning. Once the cause is put right, Retry saves and the header says "Saved to `<folder>`".
W5. **Such an answer is not a lost answer.** The tab knows nothing of that save was written, so rules 19 and S1 do not apply to it: its revision is not remembered as possibly the tab's own.
W6. **The first copy and "Copy it here too" give the same reason.** Rule 30's failure sentence and rule O6's read "Your board could not be copied to `<folder>`: `<reason>`.", with the reason of the table below, and behave otherwise as they do for any failed copy (read-only, with the sentence's "Reload to try again", for the first copy; the strip stays for the offered one, and a press after the cause is put right succeeds).
W7. **Starting Yuriful on a folder it cannot write to** prints one sentence saying so and starts nothing, as the other refusals to start do. No stack trace.
W8. **"Can’t reach Yuriful" keeps its meaning:** Yuriful is not running, or did not answer. Rule 29 is unchanged. A failure of the server that is not a refused write (a fault in Yuriful itself), and a failure after the board file is already in place (the history line), behave as before this step.

**Words on screen.** `<folder>` is the vault folder's name. `<place>` is the folder that could not be written, as a path from the vault folder with forward slashes (`Morning references/boards`), or the vault folder's name alone when it is the vault folder itself.

| Where | Words |
| --- | --- |
| Save failed, no permission | Yuriful isn’t allowed to write to `<place>`. Check the folder’s permissions, then Retry. |
| Save failed, disk full | The disk holding `<folder>` is full. Free some space, then Retry. |
| Save failed, another failure to write | Yuriful couldn’t write to `<place>` (`<code>`). |
| Reason in a failed copy, no permission | Yuriful isn’t allowed to write to `<place>` |
| Reason in a failed copy, disk full | the disk holding `<folder>` is full |
| Reason in a failed copy, another failure | Yuriful couldn’t write to `<place>` (`<code>`) |
| The command, a folder it cannot write to | Yuriful isn’t allowed to write to `<the folder's path>`. |
| The command, disk full | The disk holding `<the folder's path>` is full. |
| The command, another failure to write | Yuriful couldn’t write to `<the folder's path>` (`<code>`). |

**Worked examples.** The folder is `Morning references`.

| What happens | Before this step | From this step |
| --- | --- | --- |
| The folder is on a memory stick whose switch is set to read-only. You move an image. | "Can’t reach Yuriful. Changes stay in this tab and save when it is back.", tried again every few seconds without end. | "Couldn’t save": "Yuriful isn’t allowed to write to Morning references/boards. Check the folder’s permissions, then Retry." Nothing is tried until you press Retry. |
| You make the stick writable and press Retry. | The next automatic try saves. | The save goes through: "Saved to Morning references". |
| The disk fills up. You drop a 30 MB photograph. | "Can’t reach Yuriful", tried again without end. | "Couldn’t save": "The disk holding Morning references is full. Free some space, then Retry." The photograph stays on the canvas in the tab; no part of its file is left in `assets/`. |
| You free space and press Retry. | | The photograph's file is written, then the board. |
| You close the tab while it says "Couldn’t save". | The leave warning. | The leave warning, as before. |
| Yuriful is not running. You type a note. | "Can’t reach Yuriful …", tried again by itself. | The same. Unchanged. |
| On Windows, the board file is open in a program that holds it. You type a note. | "`Moodboard.board.jsonl` is open in another program. Close it there, then Retry." | The same. Unchanged. |
| A browser holding a board opens a new empty folder `Second`, where `boards` cannot be written. | Read-only: "Your board could not be copied to Second: Can’t reach Yuriful. Nothing was changed. Reload to try again." | Read-only: "Your board could not be copied to Second: Yuriful isn’t allowed to write to Second/boards. Nothing was changed. Reload to try again." |
| The same, with the strip: you press "Copy it here too". | The strip stays, with "…: Can’t reach Yuriful." | The strip stays, with "Your board could not be copied to Second: Yuriful isn’t allowed to write to Second/boards." A press after the folder is made writable copies the board. |
| `npm run vault -- /Volumes/Locked/refs --port 5180`, on a volume that is read-only. | Not looked at before this step; the implementer reports what it does today. | One line, "Yuriful isn’t allowed to write to /Volumes/Locked/refs.", and nothing is started. |

**Fixed for the tests.**

- `SaveAnswer` and `ImageAnswer` (`src/persistence/vaultApi.ts`) gain `{ ok: false; error: 'cannot-write'; reason: 'permission' | 'full' | 'other'; place: string; code: string }`. The server sends it with HTTP status 507. `place` is as defined under "Words on screen"; `code` is the system's code (`EACCES`).
- `cannotWriteMessage(answer: { reason: 'permission' | 'full' | 'other'; place: string; code: string }, folder: string): string`, exported from `src/persistence/httpBoardStore.ts`, gives the three "Save failed" sentences of the table.
- A save or an image upload that gets this answer rejects with a `StorageBusyError` whose message is that sentence. That is what gives the state of rule 17 without a second copy of it.
- `copyFailureReason` (`src/persistence/firstCopy.ts`) gives the three reasons of the table for such an error.
- A stand-in for a folder that cannot be written, beside `fakeHoldByRefusingRename` in `src/persistence/vaultRules.testkit.ts`: `fakeRefusingWrites(dir: string, code: string): () => Promise<void>`. While it is in place, creating or writing a file directly inside `dir`, and creating `dir`, fail with that code as Node reports it; reading, and everything outside `dir`, work as usual. The function it returns puts everything back. It patches the functions `server/files.ts` writes with, as the other stand-in patches the move.

**Settled while the tests of 2g were written** (Neon, from this section alone; on the code before the step the coordinator saw 50 of the 62 unit tests fail and 12 pass, the 12 being the stand-in's own tests and those of W3 and W8):

- **`place` when `boards/` or `assets/` does not exist yet and cannot be made** is the vault folder's name alone: the folder that refused the write is the vault folder.
- **The command names the folder by its full path,** worked out from what was typed (`./refs` is printed as the whole path), so the line can be acted on wherever it is read.
- **The command has a third sentence** for a failure that is neither of the first two, added to the table above.
- **Unchanged and outside this step:** an image upload answered with a failure of Yuriful itself is not counted as Yuriful being unreachable, as a save is; it fails as an ordinary error. Reported by the test writer; left as it is.

**Settled while 2g was built** (Opus, from the tests; merged and run again by the coordinator: lint, typecheck and build clean; `npm test` 2,648 passed and 4 skipped; browser tests 825 of 825):

- **One place for the reasons and one for the words.** `server/files.ts` sorts a system code into the three reasons of W2 and wraps the writes (`writingIn`, `CannotWriteError`); `src/persistence/cannotWrite.ts` builds every sentence of the table, for the tab and the command alike. The tab takes the folder's name from the first part of `place`.
- **What counts as a refused write** is an error from the file system that carries a system call and a code. Anything else is a fault in Yuriful and stays as it was (W8).
- **`boards/` and `assets/` are made again at save time when missing,** inside the vault folder only. A vault folder that has itself gone, before it holds a saved board, answers "Yuriful couldn’t write to `<folder>` (`ENOENT`)." where it said "Can’t reach Yuriful". Once it holds a saved board, rule 14 comes first: see "Review of 2g".
- **The tests, corrected by the implementer.** The Windows deny rule of the browser tests also took away listing the folder, which is the case this step leaves out; it now denies only creating and writing, as `chmod 555` does on macOS. A type error in the stand-in and three unused lines were put right. One test was added for the command's third sentence.
- **Broken on purpose, each caught:** the server answering as before (37 unit tests), the tab retrying by itself (1 unit and 3 browser tests), the refused revision remembered as possibly written (the 3 tests of W5), a temporary file left behind (1), a refused move answered as cannot-write (the 6 of W3); and by the coordinator, the tab taking the new answer for Yuriful not running (19).
- *Known limit.* A vault on a disk that is read-only does not open at all, even to look at: Yuriful cannot write its own running mark there (W7).
- *Known limit.* A folder that cannot be listed or read still shows "Can’t reach Yuriful", and the command started on one prints a stack trace. Outside this step.
- *Known limit.* A file under `.yuriful/local/` that cannot be read while starting is reported as a folder that cannot be written. A disk that fills part-way through starting can leave `boards/` created.
- *Known limit, from the Mac test fixes.* The server answers a request over its size limit and closes before it has read all of it. A save over about 96 MB of text then shows "Can’t reach Yuriful" and is retried without end, where it should say it is too large; an image over 512 MB stalls the page first. The limits are 64 MB of board text and 512 MB for one image. `server/handler.test.ts`, "answered 413, all of it read", is right and fails about one run in six on macOS for this reason. Low priority: no ordinary board comes near those sizes. The fix on offer is to read the whole request before answering.

**Review of 2g, first review** (Sol, by hand on `seoyeon`: macOS 27.2.1, Node 22.23.5, Chrome 158, at `26253fae`; real `chmod`, and a 4 MB disk image filled until writing stopped). Priorities are the coordinator's.

Held: the "Couldn’t save" sentence, Retry and one request in fifteen seconds for `boards/` made read-only; three edits made meanwhile all saved on Retry; reload and close raise the leave warning; an image into a read-only `assets/` stays on the canvas, leaves nothing half-written and saves on Retry; a missing `boards/` is made again; "Copy it here too" names the reason and works on a second press; the command prints one sentence, ends and leaves nothing listening; **a disk that is really full** says so, keeps the last board byte for byte and saves on Retry once space is freed; a read-only disk refuses to start with the permission sentence; stopping Yuriful still shows "Can’t reach Yuriful" and saves by itself when it is back; a read-only board file in a writable folder is replaced as usual on macOS.

1. *Low, known limit.* The whole vault folder is renamed away while Yuriful runs and already holds a saved board; the next edit shows "This board was changed outside Yuriful, so this tab stopped saving", and that edit is gone after the reload, even when the folder is put back. Rule 14 decides it: the board file is not the one the tab saved against. It takes a folder vanishing under a running Yuriful (a memory stick pulled, a network folder dropping); the tab says at the first edit what is lost. The sentence above about `ENOENT` was too wide and is corrected. *On offer:* answer cannot-write, keeping the tab editable with Retry, when the board file is missing because its whole folder is; that changes an edge of rule 14 and costs a review round.
2. *Not a fault.* The first-copy failure has no Reload button. It never had one: the sentence ends "Reload to try again." and the browser's reload does it, as for every failed first copy since rule 30. W6's wording read as if a button existed and is corrected above.
3. *Documents only, corrected.* The README said nothing is tried again until Retry is pressed. An edit made while "Couldn’t save" is showing saves as any edit does, and carries the waiting edits with it; W4's "nothing is tried again by itself" holds. README and Expected behaviour now say so.
4. *Low, dismissed.* "Yuriful couldn’t write to `<place>` (`ENOENT`)." leaves a person to work out that a folder is missing. It is the sentence for every failure the first two do not name, and a missing folder is rare.
5. *Tests, settled.* On this Mac two tests of the command in `e2e/vaultCannotWrite.spec.ts` failed because Node printed a warning about `NO_COLOR` and `FORCE_COLOR` in front of the one sentence; the reviewer's shell sets `NO_COLOR`. Reproduced on Windows and fixed in the tests by Opus (`1eaea88c`): the command is started without either setting, and what the tests expect of it is unchanged. Three tests of W3 and two of `server/otherVault.test.ts` had failed with "Can’t reach Yuriful" under a change the reviewer made to keep the tests' own ports inside 5180 to 5189, which the brief did not ask for. Run again on the same Mac without it: the rules of 2g 63 of 63, `server/otherVault.test.ts` 7 of 7 in five runs, the browser tests of 2g 8 of 8 with real `chmod`.

**Review of 2g, adversarial review** (Sol on Windows, in its own copy at `12428b6f`, with real deny rules and injected failures). Priorities are the coordinator's. Nothing is above low, so the reviewing of this step ends here.

Held: with an ordinary deny rule the edit stays in the tab, nothing retries on a timer, the leave warning appears and Retry saves; a refused image sends no board save; with images written and the board refused, both copies leave the browser's board and the mark alone and the next try reuses the images and saves one board; a write cut off part-way leaves the old board byte for byte and no temporary file; a failed history line leaves the new board readable and the next line covers the gap; a real held file gives rule 17 as before; a stale tab is refused; stopping and starting Yuriful recovers by itself; a refusal at the first write of the running mark prints one sentence.

1. *Low, known limit.* A folder that allows making files but not deleting them: a first save puts the whole board in place, Windows then refuses to remove the temporary name, and the answer is 507. The tab says the save failed; the next edit is refused as a change made outside (rule 14) and is gone after the reload, which opens the first version. Both copies say they failed with the board and images already in the folder; a reload opens the copy without its notice. A temporary name is left, and a later start trips on it while deleting is still denied. It takes permissions of an unusual kind (create without delete); saved work is not lost. *On offer:* count the board as saved once it is in place, whatever happens to the temporary name; a change to the placing step of rule 16 and a review round.
2. *Low, dismissed.* A closing save answered 507 is still remembered as possibly written, against the letter of W5. Shown with two tabs: tab 1's change is refused, tab 1 is hidden, the folder is made writable, tab 2 saves a board that is byte for byte the one tab 1 was refused, and tab 1's next edit then saves over it without rule 14 stopping it. Nothing is lost: what tab 1 saves over is exactly what tab 1 holds. It was noted when the step was built. The mechanism is the lost-answer memory of S1, which also drew the low finding 3 of "Review of 2f": a second low finding in one place, mentioned to the owner as a sign.
3. *Low, known limit, older than this step.* A full disk at the very move over an existing board (W3 leaves that move as it was) is still answered 500: "Can’t reach Yuriful", retried by itself, and the temporary file is left. The old board is untouched and the next save goes through. Shown by injecting the failure only.
4. *Low, dismissed.* The vault folder is a junction and its target is changed while Yuriful runs on it: `boards/` and `assets/` are made in the new target. Nothing is lost, and it takes re-pointing a link under a running Yuriful.
5. *Low, dismissed.* A write that fails while the running mark is completed at start prints a stack trace where W7 wants one sentence. It takes the disk filling in that instant; the next start works and no board is touched.
6. *Documents, corrected.* The README now says a save is also tried when you switch away from the tab; README and Expected behaviour name the exceptions above.

**Not in this step:** a folder that cannot be read; telling a board file that may not be replaced from one that is held (W3); a failure of Yuriful itself.

**Tests of the rules first** (Neon), then the implementation (Opus), as in the steps before. *Not verifiable here:* a disk that is really full; that case is driven through the stand-in only. Real permissions are tried by the reviewer, on macOS with `chmod` and on Windows with a deny rule on a temporary folder.

**Done when** a review reports no fault a person would meet in ordinary use, and nothing that loses work, crashes or leaves a board unsavable. The first review uses the app by hand; the adversarial review follows, since the step touches saving.

### The test harness (fixed here so tests can be written from this document)

```ts
// src/persistence/testing/vaultHarness.ts  (Node; starts the real server on a temporary folder)
export interface VaultHarness {
  folder: string                               // the vault folder on disk
  url: string                                  // http://127.0.0.1:<port>
  token: string
  store(board?: string): BoardStore            // the store the app uses, pointed at this server
  stop(): Promise<void>                        // stop the server; the folder stays
  start(): Promise<void>                       // start it again on the same folder and port
  stopAfter(step: 'image' | 'temp' | 'move' | 'history' | 'answer'): void   // the next save stops the server after this step
  history(board?: string): Promise<HistoryLine[]>   // this computer's history of the board, with every line's operations in full
  device: string                               // the device name this server runs as
}
export function startVault(folder?: string, opts?: { device?: string }): Promise<VaultHarness>
```

`startVault` twice on one folder with two device names stands for two computers sharing a folder: stop one, start the other. Every route of the server is under `/api/`; `GET /api/vault` answers 200 with a JSON body to a request that rule 28 allows. The token travels as the cookie `yuriful_token` or as `Authorization: Bearer <token>`.

The history file's lines, for tests that read it:

```ts
interface HistoryLine {
  v: 1
  at: number                 // milliseconds since the epoch
  author: EntryAuthor
  base: string | null        // revision it starts from; null on the first line and on a line that starts again from an empty board
  rev: string                // revision it produced
  ops: Op[]
}
```

## Tests of the rules, built first

1. **The recorded grid:** one test per cell of "What today's store does", written against `BoardStore` and run against both stores.
2. **The file (rules 7 to 12):** over every board in the frozen references and 200 seeded random boards: written and read back gives the same board; written twice gives the same bytes; one moved item changes one line. The name tables above, one test per row.
3. **The history (rules 20 to 22):** 200 seeded sequences that mix ordinary saves, saves with no operations, saves with wrong operations, edits to the file from outside, and a stop at each step of "A save cut short". After every step, the history applied from an empty board gives the board in the file.
4. **The first copy:** one test per cell of its grid, and a check that the browser's storage is byte for byte what it was.
5. **Who may ask:** one test per row.
6. **In a real browser,** against a real Yuriful on a temporary folder: start, copy a board with images, edit, reload, close and reopen; stop Yuriful mid-edit and start it again; hold the board file open in another program during a save; change the file outside while the tab is open; pan and zoom and see the file unchanged.

Every new test is shown to fail once, by breaking the code it covers.

## Slices and review

- **2-0: the measurements and the recorded grid** (test 1 against today's store). No app change. *Done.*
- **2a: the pure parts** (`boardFile.ts`, `opsCompact.ts`, `vaultNames.ts`; test 2, the name tables, and the small form of operations turned back exactly). Nothing calls them yet. *Done* (`c8309115`, `84f5c64e`; review under "Review of 2a").
- **2b: the vault on disk, the server and the store that talks to it** (`server/`, `httpBoardStore.ts`, the harness; tests 1, 3 and 5 against the new store, and two computers sharing a folder). The app does not use it yet. Starts when 2a's review is settled; its tests are written from this document while 2a is built. *Done* (`1c1dea2d`, `7e026e24`; review under "Review of 2b").
- **2c: the tab saves to it** (the `vault` command, the app choosing its store, the view, the words, "can’t reach", the save as the tab closes, pasted image names; test 6 without the copy). Starts when 2b's review is settled. *Done* (`02e36a37`, fixes `990ab9a0` and `c407228e`; reviews under "Review of 2c" and "Second review of 2c").
- **2c-2: the whole id in an image’s name** *Done (`5bf78c59`; see "Settled while 2c-2 was built" and "Review of 2c-2")* (rule 12 as the owner changed it; `vaultNames.ts`, the server’s matching of images to files, the name tables and the tests of both). Its tests are rewritten from this document while 2c is finished; it starts when 2c is committed and is reviewed by Sol in its own copy.
- **2d: the first copy** *Done* (`31b1d649`, `600c1347`; review under "Review of 2d") (test 4 and the rest of test 6), with the README, Expected behaviour and the project description in `AGENTS.md` updated to say where a board lives. Starts when the reviews of 2c and 2c-2 are settled, so that the first real image file is written with its final name.
- **2e: in a folder, the view is not a change to save** *Done* (`82d999ec`; see "Settled while 2e was built" and "Review of 2e") (rules V1 to V7 under "After the slice"). Tests of the rules first.
- **2f: the copy is offered after the first time** *Done* (`717be7eb`, fixes `169ff63e`; see "Settled while 2f was built" and "Review of 2f") (rules O1 to O10 there). Tests of the rules first; built after 2e, since both touch the editor.
- **2g: a folder Yuriful cannot write to says so** *Done* (`26253fae`, documents `12428b6f`, a test fix `1eaea88c`; see "Settled while 2g was built" and "Review of 2g") (rules W1 to W8 under "After the Mac check"). Tests of the rules first.

Each is one commit under about 1,500 lines. As in Slice 1, the implementation is written by Claude Opus 5.5 on high and the tests of the rules by Gemini 4 Neon on high, each in its own checkout and from this document alone; the coordinator merges and runs the full gate on the merged commit. From 2b on, the tests of the rules are written first and handed to the implementer, who may not change them: a server has many small agreements with its tests (paths, routes, the order of steps) that are quicker settled by running them than by a round of merging. Where a test and this document disagree, the document wins and the disagreement comes to the coordinator.

**Review:** GPT-6.2 Sol on xhigh, in its own copy, after each commit. From 2b on, the first review uses Yuriful as a person would: start it on a folder, copy a real board with photos, work on it, close the tab mid-edit, stop and restart Yuriful, open the board file in another program while saving. The adversarial review comes after that.

**Checks:** the full gate on each commit: `npm run lint && npm run typecheck && npm test && npm run build`, then `npm run test:e2e`. Server code gets the same lint, typecheck and unit tests. The existing browser tests must pass unchanged, apart from the one known failure at `e2e/interleaving.spec.ts:833`.

**Done when** a review reports no fault a person would meet in ordinary use, and nothing that loses work, crashes or leaves a board unsavable.

## Decisions I made in this draft

Each can be changed by a word from the owner before the briefs go out.

- **The board file is lines, and is called `.board.jsonl`.** The specification's sketch called it `.board.json`. One item per line is what makes a Git diff show only what changed (spec rule 17); a file of lines is not ordinary JSON, and the extension now says so.
- **No picture's exact original name is kept.** The file name is the record, with the characters Windows refuses removed. The companion file of Slice 11 can hold more.
- **A file changed outside is noticed at the next save or reload** (rule 35), not the moment it happens.
- **A non-empty folder needs `--init`** (rule 2).
- **The device's name is the computer's name** (rule 22). A way to rename it comes with hosting.
- **Yuriful starts through the same development server as today.** A packaged server that needs no build tools comes with hosting.
- **History keeps a second copy of each board** under `.yuriful/` (rule 21), so that a change made outside Yuriful can still be written into the history.

Made after the measurements of step 2-0:

- **A save sends what changed, not the whole board** (rule 14a). Nothing looks different. It is what lets an edit made just before you close the tab reach the folder: the whole board is too large for the browser to send from a closing page, and the changes are not.
- **History stores a text change as the part that changed** (rule 23). The plan had said that if an hour of writing passed 20 MB, a rule for folding saves together would come to the owner. It passed 20 MB in every card measured. Storing only the changed part brings an hour to under 2 MB and loses no step of the history, so no saves are folded together and there was no trade to put to the owner.
- **The leave warning stays as it is today:** closing within half a second of an edit asks whether to leave. The measurements showed the save would usually have arrived anyway; removing the warning would be a change to what a person sees, and is not made here.

Made while 2a was built (the details are under "Settled while 2a was built"):

- **An image's id is written into its file name as letters and digits only.** Nothing looks different for almost every image: the eight characters in the name are the same as before. It matters when two images happen to start with the same eight (about 1 chance in 10,000 in a vault of 1,000 images): the second file's name carries a few more characters of its id, and both pictures are still found.
- **A picture whose file you rename is still found, as long as the id at the end of the name is kept,** even if you delete the whole name before it.
- **A file name never starts with a dot.** An image that arrives as `.hidden.png` is stored as `hidden-` and its id, because sync tools skip files whose names start with a dot.

Made by the owner on 3 December 2026, after the review of 2b:

- **An image’s file name carries its whole id,** not eight characters of it. `hero-ref.png` is stored as `hero-ref-3f2a9c1e4b7d4c2a9e1f0a6b5c8d7e2f.png`. Two images can then never be taken for each other, on one computer or across three, and rule 12b, which only made that unlikely on one computer, is withdrawn. The two decisions above about eight characters and about more characters for a second image no longer apply; a renamed file is still found by the id at the end of its name.

## Questions for the owner, as answered

Answered 3 December 2026: **1 B, 2 A, 3 A, 4 as written, with pasted images tidied and named after where they land, 5 `127.0.0.1:5173`.** The owner also named three computers (rule 22), which opened rule 22a. The options are kept as the record of what was chosen.

1. **Once your board has been copied into a vault, what should the old way of starting (`npm run dev`, no folder) do?**
   - A. Keep working on the browser's copy, as today. *Adds:* nothing. The two copies drift apart and nothing tells you which one you are on.
   - B. Open the browser's copy read-only, with a line saying the board now lives in your vault. A browser that never copied a board works as today. *Adds:* one marker in the browser, one banner, three cells in the copy grid.
   - C. Remove the browser-only way: without a folder the app only says how to start Yuriful on one. *Adds:* moving all 747 browser tests onto a server, each with a folder of its own, which is a slice by itself.
2. **An image you delete from the board: what happens to its file?**
   - A. It stays in `assets/`. *Adds:* nothing now; unused files gather until a later "tidy unused images" command.
   - B. It moves to a bin under `.yuriful/` and is removed after 30 days. *Adds:* the bin, a rule for an image two boards share (Slice 3), and a rule for history that still names it.
   - C. It is deleted once nothing uses it, as the browser store does today. *Adds:* the same two rules, and a deleted original cannot come back.
3. **Two tabs on one board.**
   - A. As today: both open; the one that falls behind goes read-only the next time it saves. *Adds:* nothing.
   - B. The second tab opens read-only at once and says where the board is open, with a way to take over. *Adds:* a held connection from each tab, a grid of about eight cases (tab closed, crashed, asleep, taken over, the first one comes back), a banner with a button, and worked examples for you first. A slice of its own (2d).
4. **File names:** as you wrote them, or tidied (the tables above)?
5. **Which address do you open Yuriful at today:** `http://localhost:5173`, or `http://127.0.0.1:5173`? The browser treats them as two places, and the first copy only finds your board at the one you use.
