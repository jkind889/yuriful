# Agent canvas, Slice 3: many boards

**Status:** the owner read the draft on 6 December 2026 and said to start. The five questions were answered that day (recorded at the end), and the choices listed near the end were put to them and not changed. **Base:** `feat/agent-canvas-slices-3-4`, cut from `feat/agent-canvas-slice-2` and shared with Slice 4, because every agent's checkout starts from the one commit the coordinator sits on. **Reads with:** [the specification](agent-canvas-spec.md) (sections 5 and 6) and [the Slice 2 plan](agent-canvas-slice-2-plan.md), whose rules stay in force for each board unless a rule here says otherwise. **Runs alongside** [Slice 4](agent-canvas-slice-4-plan.md); the order of their steps is under "Slices" in both.

A bare "rule 14" is a rule of the Slice 2 plan. Rules of this plan are B1 to B40.

## What changes for the person using the canvas

- **A folder holds as many boards as you like.** Each board is its own file in `boards/`, as the one board is today.
- **Each board has its own address.** `http://127.0.0.1:5173/b/Moodboard` is the board "Moodboard". Reload, the back button, bookmarks and two tabs on two boards all work as addresses do.
- **The address you open today takes you back to your board.** `http://127.0.0.1:5173` opens the board this browser had open last. With no last board it shows the list.
- **A board list** at `/boards`: every board, most recently changed first, with New board, Rename, Duplicate and Delete.
- **A menu in the header,** beside the board's name: your boards, New board, All boards. Switching does not need a trip to the list.
- **Renaming a board renames its file.** "Moodboard" renamed to "Album: rev 2?" becomes `Album rev 2.board.jsonl`.
- **A deleted board can be brought back.** It goes to "Deleted boards" in the list, with Restore, and is removed for good after 30 days.

Everything on the canvas works as before. `npm run dev` without a folder keeps its one board in the browser and gets no list and no menu.

## Rules

### Addresses

B1. A board's address is `/b/<name>`, where `<name>` is its file's name without `.board.jsonl`, written so that an address can carry it (a space is `%20`). The app's page is served at `/`, `/boards`, `/new` and every `/b/…`.
B2. **`/`** goes to the board this browser opened last in this folder, when that board is still in the folder; to `/new` when the folder holds no board at all (as today: an empty folder opens an empty board, and rules 30 to 33a and O1 to O10 decide about a copy exactly as they do now); otherwise to `/boards`. It replaces the address, so Back does not bounce.
B3. "Last" is remembered by this browser for this folder as the board's own id, not its name, so it survives a rename. It is set each time a board opens. A browser that cannot keep it opens the list.
B4. **`/new`** is a new, empty board named "Untitled board" with the name selected and ready to type. Nothing is written until the first edit (rule 18 and "Not saved yet", as today). The first save creates the file, named from the title as rule 11 names it, and the address becomes that board's `/b/<name>` in place.
B5. **`/b/<name>` with no such board** shows the list with one line above it: "There is no board named “`<name>`” in `<folder>`." Nothing is created.
B6. **Opening another board is an ordinary page load,** from the list, the menu or the address bar. A tab holds one board for as long as it lives. So everything rule 36 says about leaving a tab holds for switching: the edit either reached the folder or the browser's leave warning was shown.
B7. The tab's title is "`<board>` · yuriful" as today, and "Boards · yuriful" on the list.

### The list

B8. `/boards` lists every file in `boards/` that ends in `.board.jsonl`, most recently changed first (the time the file was last written). Each row shows the board's title and when it changed ("today 14:02", "3 Dec"). There is no picture of the board in this slice; pictures come with Slice 6.
B9. Two boards with the same title each show their file name after the title, in a quieter tone: "Moodboard · `Moodboard 2.board.jsonl`". A board with a title all its own shows no file name.
B10. A board file that cannot be read, or is from a newer Yuriful, is listed under its file name with the reason of rule 24 in a few words ("can’t be read", "saved by a newer Yuriful"). It opens read-only as today. Rename, Duplicate and Delete are not offered for it, except Delete for one that cannot be read.
B11. A click on a row, or Enter on it, opens the board. Each row has a button that opens its actions: **Rename**, **Duplicate**, **Delete**. The row itself is a link, so "open in new tab" works.
B12. **New board** is a button above the list and goes to `/new`.
B13. An empty folder never shows the list by itself (B2). The list reached on purpose in an empty folder says "No boards yet." under the heading and the New board button, as in the drawing the owner approved on 8 December 2026 (the rule first said above the button).
B14. The list is as fresh as its last load. It is loaded when the page opens and when the tab is shown again; nothing is pushed to it in this slice.
B15. If Yuriful cannot be reached, the list page says "Can’t reach Yuriful. Reload to try again.", as a board does when it first opens (rule 29).

### The menu in the header

B16. A small button beside the board's name opens a menu: up to eight boards, most recently changed first, with the open board marked; then **New board**; then **All boards**. The board's name itself stays what it is today: the field you rename it in.
B17. Keys: Enter or Space on the button opens it with the first row focused; Up and Down move; Enter opens the row; Escape closes it and returns focus to the button; a click outside closes it. It is loaded each time it opens.
B18. The menu is not shown without a folder (`npm run dev`), and not on a tab that opened read-only because Yuriful could not be reached.

### Renaming: the file follows the title

B19. A board's file is named from its title by the rule that names a new board today (rule 11, `boardFileName`): characters a file name cannot hold are dropped, and a name already taken in `boards/` gets a number.
B20. **When a save finds the file's name is not the one its title gives, it renames the file** after the board is safely written under the old name (rule 16 is unchanged). The save's answer carries the new name and the tab's address changes in place. A name that is the title's name with a number after it counts as right, so a board called "Moodboard 2" on disk is not renamed when "Moodboard" becomes free.
B21. **A rename that cannot be done never fails the save.** If the file is held by another program, or the folder refuses, the board is saved under its old name and the next save tries again. Until then the address and the list show the old file name; the title is already the new one everywhere.
B22. A title changes when you leave the name field or press Enter, as today, so typing a long name renames the file once.
B23. Renaming in the list edits the title in place (Enter keeps, Escape cancels) and saves it as a change to the board, with its line in the history. If the board is open in a tab that has unsaved edits, rule 34 applies to that tab at its next save, as for any change made in another tab.
B24. **This computer's history follows the board, not the file name.** What Yuriful keeps for itself about a board (its history and its own copy, rule 22b) is found by the board's own id. A board file whose id this computer knows under another name, while no file of that name is left, is the same board renamed: its history carries on. This is what a rename made on another computer looks like when it arrives.
B25. Two files with the same id (the copy a sync tool makes when two computers disagree) are two boards in the list. The history stays with the one this computer last wrote; the other starts a history of its own, as a board that arrived from outside does today (rule 22d).
B26. A file renamed by hand in a file manager keeps its title. At its next edit in Yuriful the file is named after its title again (B20).

### Deleting and bringing back

B27. **Delete** moves the board's file out of `boards/` into this computer's own bin (`.yuriful/local/<this computer>/bin/`), together with this computer's history of it. No confirmation is asked. A notice at the foot of the list says "“Moodboard” was moved to Deleted boards." with **Restore**.
B28. Its images stay in `assets/` (rule 13).
B29. The list ends with **Deleted boards**, closed by default, showing each deleted board's title and the day it was deleted, with **Restore**. It is not shown when the bin is empty.
B30. **Restore** puts the file back in `boards/` under the name its title gives now (numbered if that name has been taken since) with its history, and the board is in the list again.
B31. A board is removed for good 30 days after it was deleted. Yuriful checks when it starts and each time the list is loaded. Nothing else ever empties the bin.
B32. **A tab whose board was deleted** finds out at its next save or reload. The save is refused and nothing is written; the tab goes read-only with "This board was deleted. Restore it from the board list to keep working on it." and a link to the list. What it had not saved is not saved, as in rule 34. A reload of its address is B5. This is for a board that lies in this computer's bin. A board file that has gone from `boards/` any other way (removed by hand, or a deletion carried from another computer) is what it is today: a board changed outside Yuriful, and the tab goes read-only with that sentence (rule 35).
B33. The bin belongs to the computer that deleted. On another computer the file simply goes when the sync tool carries the deletion, and comes back when a restore is carried.
B34. A delete that cannot be done (the file is held, the folder refuses) leaves the board where it is and says why with the sentence of rule 17 or of rule W1.

### Duplicating

B35. **Duplicate** makes a new board from the board as it is saved in the folder: the same items with the same ids, the same images (the same files; nothing in `assets/` is copied), a new board id, and the title "`<title>` copy" ("`<title>` copy 2" when that is taken). Its file is named from that title. Its history starts with one line whose author is Yuriful.
B36. The copy appears at the top of the list and is not opened. Edits waiting in an open tab of the original are not in it.

### What each board keeps to itself

B37. Every rule of Slice 2 about one board holds for each board separately: its revision and refusals (14 to 19), its history (20 to 23), its view in each browser (26, already kept by board id), two tabs (34), a change made outside (35), the closing save (36), and what a refused write shows (W1 to W8). Two tabs on two different boards never get in each other's way.
B38. Saves to different boards do not wait for each other. Two saves to one board are taken one after the other, as rule 14b says.
B39. A pasted image is named after the board and frame it was pasted into (rule 12a), now with more than one board to be named after.
B40. The first copy (rules 30 to 33a) and "Copy it here too" (O1 to O10) are offered exactly while the folder holds no board. Boards in the bin do not count as boards.

## Worked examples

### Where an address takes you

| You open | The folder holds | This browser's last board | You land on |
| --- | --- | --- | --- |
| `127.0.0.1:5173` | Moodboard, Sleeves | Sleeves | `/b/Sleeves` |
| `127.0.0.1:5173` | Moodboard, Sleeves | none (a new browser) | `/boards` |
| `127.0.0.1:5173` | Moodboard, Sleeves | a board since deleted | `/boards` |
| `127.0.0.1:5173` | nothing | none | `/new`, an empty "Untitled board" (or the copy of rule 30) |
| `/b/Sleeves` | Moodboard, Sleeves | Moodboard | `/b/Sleeves`, and Sleeves is now the last |
| `/b/Sleves` (a typo) | Moodboard, Sleeves | Moodboard | the list, with "There is no board named “Sleves” in Yuriful." |
| an old bookmark `/b/Moodboard` | the board has since been renamed "Album: rev 2?" | Album: rev 2? | the list, with the same sentence for "Moodboard" |
| `/new`, then you type a title "Tour posters" and add a photo | | | the address becomes `/b/Tour%20posters` without a reload |

### Renaming

| The file is | You rename the board to | The file becomes |
| --- | --- | --- |
| `Moodboard.board.jsonl` | Album: rev 2? | `Album rev 2.board.jsonl` |
| `Moodboard.board.jsonl` | moodboard | `moodboard.board.jsonl` |
| `Sleeves.board.jsonl` | Moodboard, while another board is `Moodboard.board.jsonl` | `Moodboard 2.board.jsonl`; the list shows both file names (B9) |
| `Moodboard 2.board.jsonl` | (nothing; the other Moodboard is deleted) | stays `Moodboard 2.board.jsonl` |
| `Moodboard.board.jsonl` | ??? | `Board.board.jsonl` |
| `Moodboard.board.jsonl`, open in another program on Windows | Album | while the program holds it nothing is saved ("Couldn’t save", rule 17); Retry after it lets go saves the title and the file becomes `Album.board.jsonl`. Only when the program takes hold between the write and the rename is it saved as `Moodboard.board.jsonl` and renamed at the next save (B21). *Corrected after the first review of 3b.* |
| `refs.board.jsonl` (you renamed the file by hand; its title is still Moodboard) | (you move a photo) | `Moodboard.board.jsonl` |
| On `naky`: Moodboard renamed to Album. On `yoru`, after the sync | | `yoru` lists "Album" once, and its own history of the board carries on |

### Deleting

| You do | You see | In the folder |
| --- | --- | --- |
| Delete "Sleeves" in the list | The row goes; "“Sleeves” was moved to Deleted boards." with Restore | `boards/Sleeves.board.jsonl` is gone; its photos are still in `assets/` |
| Restore, a week later | "Sleeves" is in the list again, changed "today" | The file is back, with its history |
| Restore, after making a new board called "Sleeves" | Two rows titled Sleeves, each with its file name | The restored one is `Sleeves 2.board.jsonl` |
| Nothing, for 30 days | It is no longer under Deleted boards | The file is removed from the bin |
| Delete a board that is open in another tab, then edit in that tab | That tab: "This board was deleted. Restore it from the board list to keep working on it." | Nothing is written; that last edit is not kept |

## Fixed for the tests

These are fixed now so that the tests of the rules can be written from this document before the code.

- **Routes,** all under `/api/` and all answering only what rule 28 allows. `<file>` is the board file's whole name, encoded.
  - `GET /api/vault` as today, without `board`.
  - `GET /api/boards` → `{ boards: BoardRow[], deleted: DeletedRow[] }`. `BoardRow` is `{ file, id, title, changed, state: 'ok' | 'newer' | 'unreadable' | 'busy' }` (`id` and `title` null when not `ok`); `DeletedRow` is `{ bin, title, deleted }`, `bin` being the bin file's name.
  - `GET /api/boards/<file>` → today's `LoadAnswer`, plus `{ state: 'gone' }` when there is no such file.
  - `POST /api/boards/<file>/save` → today's `SaveRequest` and `SaveAnswer`; `file` in the answer is the name after any rename. A board that lies in this computer's bin answers `{ ok: false, error: 'deleted' }` (HTTP 410); that begins with step 3b. A board whose file is simply not there answers as today, `{ ok: false, error: 'conflict', outside: true }` (HTTP 409), whatever `base` it names. A new board is saved to `POST /api/boards/new/save` with `base: null`.
  - `PUT /api/assets/<id>?board=<file>` and `GET /api/assets/<file>` as today.
  - `POST /api/boards/<file>/rename` `{ title }`, `POST /api/boards/<file>/duplicate`, `POST /api/boards/<file>/delete`, `POST /api/bin/<bin>/restore`, each answering `{ ok: true, file }` or a refusal of the kinds a save has. *Since 8 December 2026 the first three also carry the row’s `id`: see "After the slice: the list’s actions carry the board’s id".*
- **The bin:** a deleted board is `bin/<time> <file>` where `<time>` is `2026-12-06T22-10-05Z`; its history lies beside it under the same name. The 30 days are counted from that time.
- **In the browser:** the last board is kept as `yuriful.last.v1.<vault key>` holding the board's id.
- **The stand-in clock:** the server takes its clock from an option, as the tests of Slice 2 pass `at`, so that 30 days can pass in a test.

## Settled while the tests of 3a were written

The test writer (Neon) raised these; each is settled here so that the implementer and the tests agree. Where a test was written to another reading, the implementer changes the test to this one and says so.

- **`changed`** in a list row is the time the file was last written, in milliseconds since the epoch. A row is always given it, whatever the board's state.
- **The list does not wait for a held file.** A board file another program holds at the moment the list is read is listed as `busy` at once; the two-second wait of rule 17 is for loads and saves.
- **Two rows with the same `changed`** are in file-name order.
- **A file whose name starts with a dot is not a board,** as in Slice 2 (macOS writes `._Moodboard.board.jsonl` on some disks). B8's "every file" means every other one.
- **`{ state: 'gone' }`** is answered with HTTP 200 and `device`, like every other state of a load.
- **A board name that is not a plain file name** (holds a slash or a backslash, is `.` or `..`, or does not end in `.board.jsonl`) is refused with HTTP 400 `bad-request`, and nothing outside `boards/` is read or written.
- **A missing board file is a board changed outside, not a deleted board,** unless it lies in this computer's bin (B32 as now worded). So in step 3a, which has no bin, a save or an image for a board whose file is not there answers as rule 35 does today (HTTP 409 `conflict`, `outside: true`), also when it names `base: null`: a board is only ever created through `new`. The `deleted` answer arrives with the bin in 3b. *Why:* "Restore it from the board list" would send you to a list that has nothing to restore.
- **A new board's image** is put with `?board=new` and `base: null`, before the save that creates the board.
- **An image put with no `?board=`,** and a save to `new` that names a `base`, are refused with HTTP 400 `bad-request`.
- **B4a, a new board whose answer was lost (rule 19 for a new board).** A save to `new` carries the board, and the board carries its own id. When a file in `boards/` already holds that id, the save is a save to that file, checked against `mine` as any save is: the tab's own board is found there and it carries on under that file's name. So a lost answer never makes a second file. With two files of one id (B25), it is the one this computer last wrote.
- **Whether a folder has a board** (B40, and the first copy and offer of Slice 2) is told to the tab by the list: no rows means no board. A row in any state counts; the bin does not. `chooseStore` asks for the list where it read `board` from `GET /api/vault`, in this same step.
- **The old routes go in this step.** `GET /api/board` and `POST /api/save` answer "No such route", and the tab uses the new ones. Until step 3c gives boards their addresses, the tab opens the board it opens today: the first in file-name order.

## Settled while 3-0 was built

Built by Opus; merged and checked by the coordinator on the merged tree: lint, typecheck, the unit tests (2,945 passed, 57 skipped), the build, and the whole browser suite (860 passed). No app code changed.

**What the recording is.** Every test that starts Yuriful on a folder runs in two shapes: on a folder holding only its own board, and on a folder that also holds two other boards the test never touches. Board A has a frame, a photo and a note, with the photo's file in `assets/`; board B has two notes. Every test of the second shape ends by checking that the two boards and the image are as they were, in bytes and in the time they were last written, and that no other file in the folder carries either board's name or id (no history of them, no copy, no temporary file). Plain `npm test` and `npm run test:e2e` run both shapes, so the recording cannot be skipped by accident, and a guard test fails when a new test file starts a vault and is in neither list.

**The switch for step 3a** is one line, `OTHER_BOARDS_PLACES` in `src/persistence/testing/otherBoardsShape.ts`: `['after']` today, `['after', 'before']` in 3a. Today's code opens the first board file in name order, so only "after" can pass on it. With the switch flipped on today's code, 142 of the 227 unit tests of the second shape fail and 26 of the 35 browser tests, ten of them because the test's save overwrote the other board: that is what 3a has to put right.

**How many tests it covers.** Second shape, unit: 227 run, of which 152 have the two boards in their folder and 75 never make a board of their own (refusals of a folder or a token, a new board that writes nothing, plain helpers). 49 are left in the first shape only, each named with its reason in `otherBoards.setup.ts`. Second shape, browser: 35 run, 8 left out by title.

**Left in the first shape only, and why:**

- *The test takes its own board out of `boards/`* (3): today's code then opens one of the other boards. These become tests of the many-boards rules in 3a.
- *The test lists `boards/` and expects only its own board* (14 unit, 4 browser).
- *The test lists `assets/` and expects only its own images* (22 unit, 2 browser): the other board's photo is counted. **Taken by the coordinator:** these are not left out for good. The first thing step 3a does, before it changes any app code, is to give these tests the two boards without the photo, and to see them pass on today's code. They are the tests of saving an image, which 3a changes.
- *The first copy and "Copy it here too"* (10 unit, 2 browser, and the whole of `firstCopy`, `copyOffer`): about a folder with no board.
- *`server/vaultCommand.rules.test.ts` and `e2e/vaultFolders.spec.ts`:* about folders that are missing, empty or not Yuriful's, and they never make a board.

**Chosen by the implementer:**

- The two boards arrive when the test's own board appears, not when the folder is made: on today's code an empty folder that holds two other boards opens one of them. Step 3a puts them there from the start.
- The check also notices a board written again with the same bytes, through the time it was last written.
- The boards that sort after start with a full-width tilde (U+FF5E), which sorts after every name the tests use; the ones that sort before start with "!".
- In the second shape's own test processes, four file functions and the vault's request methods are wrapped, to place the boards and to check a folder before a test removes it. Nothing the app runs is wrapped.

**Checked by breaking it on purpose (implementer):** a server that writes every other board file again with the same bytes after a save fails 77 unit tests and 18 browser tests, all in the second shape; a server that opens the last board file in name order fails 140 and 26.

**Seen once, not from this change:** the two-tabs test (`e2e/vault.spec.ts:648`) once did not load its page within 20 seconds while the implementer's computer was busy; it passed six times of six after, and in the coordinator's run of the whole suite.

## Settled before the tests of 3b were written

The coordinator settled these so that the tests of B19 to B36 can be written from this document. Each is the plain reading of a rule or of "Fixed for the tests". One point was open and the owner answered it on 7 December; it is last.

**What the four routes answer.**

- `POST /api/boards/<file>/rename` `{ title }` answers `{ ok: true, file }` with the file's name afterwards. It changes the title of the board as it is saved in the folder (B23): one line in this computer's history, a new revision, and then the file follows the title by B20. The title is settled by the rule the name field uses, not a second copy of it. A title the board already has writes nothing and answers `{ ok: true, file }`.
- `POST /api/boards/<file>/duplicate` answers `{ ok: true, file }` with the copy's file.
- `POST /api/boards/<file>/delete` answers `{ ok: true, file }` with the name of the entry in the bin, which is what `DeletedRow.bin` shows and what restore takes.
- `POST /api/bin/<bin>/restore` answers `{ ok: true, file }` with the restored file's name.
- **Refusals are a save's,** with a save's status codes: `busy` after the wait of rule 17, `cannot-write`, `newer`, `bad-request` for a name that is not a plain file name, and 409 `conflict` with `outside: true` for a board file or a bin entry that is not there. Rename and duplicate refuse a board that is from a newer Yuriful or cannot be read, with what a save to that board answers today. Delete refuses a newer board and takes one that cannot be read (B10).
- Rule 28 and 28d hold on all four routes, as on every other.
- Each takes its turn in the board's own waiting line (B38), so it never runs in the middle of a save to that board.

**Renaming (B19 to B26).**

- **When a file's name is right (B20).** After a save that was written, the file's name without `.board.jsonl` is right when it is exactly what `boardFileName` gives for the title with no other file in the way, or that followed by a space and a number from 2 up. Case counts: "Moodboard" retitled "moodboard" becomes `moodboard.board.jsonl`. Otherwise the file is renamed to what `boardFileName` gives among the other files in `boards/`; the board's own file is not in its own way, and the bin is not in anybody's way.
- **B21.** A rename that cannot be done leaves the save answered `ok` with the old name in `file`; the next save that is written tries again.
- **The history follows at once (B24).** A rename Yuriful makes itself moves this computer's record of the board in the same step: no second history, no line lost.
- **What was true before and now changes.** Until this step a later change of title did not rename the file. Tests that say so are changed to B20 by the implementer, who lists them.

**The bin (B27 to B34).**

- A deleted board is `.yuriful/local/<this computer>/bin/<time> <file>`, `<time>` being the server's clock in UTC to the second, as `2026-12-06T22-10-05Z`. This computer's history of the board and its own copy lie beside it, and every file of one deletion begins with `<time> ` and the board file's name without its ending. The tests fix the name of the board's file in the bin and nothing more about the others.
- **Delete** writes no line in the history and takes the board out of the index of histories. Images are not touched (B28).
- **In the list,** `deleted` rows are `{ bin, title, deleted }`: the title as it was when deleted, `deleted` in milliseconds since the epoch, most recently deleted first.
- **A tab on a deleted board (B32).** While the bin holds a board and `boards/` does not (told by the board's id when the request carries one, see the last point; by the file name otherwise), a save or an image for it answers HTTP 410 `{ ok: false, error: 'deleted' }` and writes nothing; a load answers `gone`. The tab goes read-only with "This board was deleted. Restore it from the board list to keep working on it." The link to the list comes with step 3c.
- **Restore** puts the file under the name its title gives now, numbered when that is taken, with its history and its own copy. It writes no line in the history. The file's time of last writing is the time of the restore, so the board is first in the list.
- **The 30 days (B31).** When Yuriful starts and each time the list is asked for, every entry whose `<time>` lies 30 times 24 hours or more before the clock is removed with all its files. One millisecond less and it stays. Nothing else removes anything from the bin.
- **The clock** is an option of the server that the tests set (named `now`, giving milliseconds), so that 30 days pass in a test.
- **B33** needs nothing built: a file that goes from `boards/` any other way is in no bin, and the list's `deleted` does not show it.
- **B40.** A folder whose only boards are in the bin has no board: the list has no rows and the first copy is offered.

**Duplicating (B35, B36).**

- The copy is made from the file as it is in `boards/`: the same lines after the first, a new board id that no file and no bin entry holds, and the title "`<title>` copy". That title is taken when a board in `boards/` (not the bin) has it, compared whatever the case; then it is "`<title>` copy 2", "copy 3" and so on. A copy of "Sleeves copy" is "Sleeves copy copy".
- Its file is named from its title (B19). Nothing is written to `assets/`.
- Its history has one line, whose author is Yuriful and whose `base` is null.
- It is the most recently written file, so it is first in the list (B36).

**A save says which board it is for (the owner's answer of 7 December).** One tab changes the title, so the file is renamed; a second tab on the same board then saves to the old name. Until now a save named only a file, and a name that was not there was "changed outside Yuriful".

1. Every save and every image the tab sends carries its board's id, as `id` beside `base`. A request without `id` is taken by its file name alone, exactly as before this step.
2. The named file is where the board is looked for first. When that file is not there, or holds another board's id, the board is looked for by its id among the files of `boards/`. With two files of one id it is the one this computer last wrote, as for a new board's lost answer (B4a).
3. Found, it is a save to that file, checked against `base` and `mine` as any save is, and the answer's `file` is the name the board has now. The tab carries on under that name.
4. Not found in `boards/`, and this computer's bin holds a board of that id: HTTP 410 `deleted` (B32). Otherwise as before: 409 `conflict` with `outside: true`. A request without `id` is answered `deleted` by its file name, as the bin point above says.

What a person meets:

| What happened | The older tab, at its next edit |
| --- | --- |
| Another tab changed the title, so the file was renamed | The save is refused as changed in another tab (rule 34, B23), as after any change made in another tab. It no longer says "changed outside Yuriful" |
| The file was renamed by hand or by another computer, and nothing in it changed | The save lands, the tab takes the new name, and the file is then named after its title (B26). Before, the tab went read-only |
| The board was renamed in one tab and deleted in another | "This board was deleted." (B32), found by id, whatever name the tab still holds |

**For step 3c, from the same answer.** A tab keeps its board's id for as long as it is open, reloads included. A reload at an address whose name is gone, in a tab that knows its board's id, opens that board under the name it has now and changes the address in place. An address nobody's tab remembers the id of is B5, as before.


## Settled while the tests of 3b were written

The test writer (Neon) raised these; each is settled here so that the implementer and the tests agree.

- **Rename, duplicate or delete of a board that lies in this computer's bin** answers HTTP 410 `deleted`, as a save to it does, so that a list left open in another tab says "This board was deleted." and not "changed outside Yuriful". A name that is neither in `boards/` nor in the bin stays 409 `conflict` with `outside: true`.
- **Rename and duplicate of a board that cannot be read** answer what a save to it answers today (409 `conflict`, `outside: true`).
- **A deleted board that cannot be read** is shown under Deleted boards by its file's name without `.board.jsonl`, and is restored under its own file name, numbered when that is taken.
- **The time of last writing after a restore and after a duplicate** is the server's clock, set on the file.
- **The one line of a duplicate's history** has the author `{ kind: 'yuriful', why: 'duplicate' }`.
- **A load is not changed by "a save says which board it is for".** A load of a name that is not there answers `gone`, as in 3a; following a renamed board on reload is step 3c.

## Review of 3-0

**Reviewer:** Sol (GPT-6.2, xhigh) on Windows, in its own copy of `5dfd3e04`, by reading the mechanism and by breaking the server on purpose, one break at a time. The question put to it: when step 3a is built on this, will the recording notice the mistakes that matter?

**What held.** The first shape still runs every test that ran before (all 109 unit files, all 825 browser cases). A history written under another board's file name fails 11 tests; removing images the saved board does not name fails 11 (at start) and 10 (at a save); a load that writes another board again with other line ends fails 14. Writing a save to the first board in name order is noticed once the other boards sort before, which is what the switch is for.

**Findings, with the coordinator's priority.** The measure here is not "would a person meet it" but "would step 3a's likeliest mistakes get past it".

| # | Finding | Priority | Why | What is done |
| --- | --- | --- | --- | --- |
| 1 | A history file named by another board's *id* is not noticed: the check looks for the board's name in file names and its id inside files, not its id in a path | Medium | Step 3a keeps history by board id (B24), so this is exactly where its mistake would land | Fixed in the follow-up to 3-0 |
| 2 | The two boards arrive after the test's first save, so a mistake made only by a first save is not noticed | Medium | True, and it cannot be otherwise on today's code, where an empty folder holding two other boards opens one of them | Step 3a puts the boards there from the start, as already planned; it is the first thing 3a does with the switch |
| 3 | A test that tries to remove its folder, fails, and goes on, is not checked at its end | Low | No test does this; it took a probe written for the purpose | Dismissed |
| 4 | Because the two boards are written before the server starts, a start-up test can pass in the second shape for the wrong reason (the boards' image made `assets/`) | Low | The same test still runs in the first shape, where nothing is put in its folder; the second shape is there for the other boards, not for start-up | Dismissed; said here so that nobody reads a second-shape pass of a start-up test as proof |
| 5 | Five browser tests about a folder that already has a board (four of the first copy, one of "Copy it here too") are left out though they pass with the two boards; and two notes are wrong: `vaultFolders.spec.ts` and two tests of `vaultCommand.rules.test.ts` do save a board, in a process the mechanism cannot reach | Medium | Step 3a changes how the tab learns whether a folder has a board (B40), which is what these five are about | Fixed in the follow-up: the five run in the second shape; the notes say what is true |
| 6 | Flipping the switch also needs an edit to a guard test that spells out `['after']` | Low | Not a hole in the recording, but the plan calls the switch one line | Fixed in the follow-up, since the file is open for 1 |

Also in the follow-up, from "Settled while 3-0 was built": the 22 unit tests and 2 browser tests that list `assets/` run in the second shape with the two boards and without the photo.

### The follow-up to 3-0

Built by Opus, test and configuration files only; merged and checked by the coordinator on the merged tree: lint, typecheck, the unit tests (2,972 passed, 35 skipped), and the build. **The whole browser suite has not had a clean run on this commit yet:** two runs made while another agent was running its own browser suite on the same computer ended with 862 passed and 5 failed, then 859 passed and 8 failed. Twelve of the thirteen failures were a page that did not load within 20 seconds and one a measurement made too early; the tests differed between the two runs and are spread over both shapes and over a spec that starts no folder at all. The three specs of the first run's failures passed 59 of 59 when run again on their own. The cause was found afterwards: checkouts that share one `node_modules` shared Vite's dependency cache and rebuilt it under each other. With the caches moved into each checkout (`39ccf254`), the whole browser suite passed on the next run, 867 of 867, with two other agents at work. One unit test in a file this does not touch timed out once at 5.3 seconds while another agent was running tests, and passed alone and in the next whole run.

- **Finding 1:** the check at the end of a test now fails for any file or folder, other than the two boards and the photo, that has either board's name or id anywhere in its path. A server that appends a line to a history file named by another board's id now fails 89 unit tests, 88 of them only through this check; before, it failed none through the check.
- **The tests that list `assets/`** (22 unit, 2 browser) run in the second shape with board A as the same board without its photo. An honest limit of this: with no photo there, these 22 add nothing against a server that removes another board's images; the 28 tests that keep the photo are the ones that notice that.
- **Finding 5:** the four "vault already has a board" tests of the first copy and row 9 of "Copy it here too" run in the second shape. The notes on `vaultFolders.spec.ts` and `vaultCommand.rules.test.ts` now say that they do save a board, in a process the mechanism cannot reach.
- **Finding 6:** the guard follows the switch; flipping it is one line.

**Where the recording stands now.** Second shape, unit: 249 tests run, 174 of them with the two boards in their folder, 75 that never make a board; 27 left in the first shape only (3 take their own board out of `boards/`, 14 list `boards/`, 10 are about the first copy with no board). Second shape, browser: 42 tests.

### Re-review of the follow-up to 3-0

**Reviewer:** Sol (GPT-6.2, xhigh) on Windows, in its own copy of `2fe93a61`, by breaking the server again.

**What held.** A history under another board's id fails every one of the 90 unit tests that reach the write, 88 of them only through the check; the same with the id as a folder's name, and with the id in a file elsewhere under the computer's own folder. The breaks of the first review are still noticed. The first shape runs the same 825 browser tests as before; the second went from 35 to 42, by exactly the four tests of the first copy, row 9 of "Copy it here too" and the two image tests. All 22 image tests and both browser ones get the two boards without the photo, the tests after them get the photo again, and the board without its photo opens with no complaint. Flipping the switch is one line.

| # | Finding | Priority | Why | What was done |
| --- | --- | --- | --- | --- |
| 1 | The five browser tests are brought into the second shape by their titles; giving one a new title drops it from the second shape with nothing to notice. It still runs in the first | Low | Takes someone renaming a test later; nothing is lost today | Dismissed; known here |

Not noticed, as expected and as accepted: a temporary file named by another board's id that is gone again before the test ends.

Nothing above low: **the review of 3-0 is closed.** The clean run of the whole browser suite was made on `39ccf254`: 867 passed.

## Settled while 3a was built

Built by Opus from the tests of its rules, on `b4a095b7`; brought onto the commits made since with a three-way merge, which found nothing to settle by hand. Checked by the coordinator on the merged tree: lint, typecheck, build, the unit tests (151 files, 3,454 passed, 46 skipped), and the whole browser suite (927 passed, none failed, in one run).

**How one `Vault` serves many boards.** For the folder: the device and its token, the index of histories, one waiting line for saves to `new` and for images, and the work of starting. For each board file: a slot with the file's name, its own waiting line (B38), the last revision seen and its history. Saving, appending to a history, reconciling and the move with its retries are the code that was there, run per slot. Which history a board file follows is decided in this order: the history whose entry in the index names this file; a history of this id whose file is no longer there (a rename, B24); a history file of this id that has no entry; otherwise a new one.

**Decisions the implementer made that a person could meet,** each taken by the coordinator as within the plan and told to the owner:

1. **Two tabs that each start a board in an empty folder make two boards** ("Untitled board" and "Untitled board 2"). Before, one landed and the other was refused. This is B4 as written: a first save makes a file. Until boards have addresses (step 3c) the second cannot be opened from the page; it is in the folder.
2. **The first copy still lands once.** Two tabs that race to copy the browser's board both give it the same id, made from the board's content, so the second is a save to the first one's file (B4a) and that tab opens the board the first copied, as rule O7 says. `BoardStore` gains an optional `setNewBoardId`.
3. **A board is recorded in this computer's history when it is first opened here,** not when Yuriful starts. At start only boards this computer has opened are read. It must be so: the recording fails any test in which something is kept about a board nobody opened.
4. **Histories an earlier build kept under the file's name are left on disk and never read.** The first open of such a board starts a history by id with one "not recorded" line. No board data matters yet.

**Smaller ones:** the names of history files (the id with other characters as `%xx`; an id over 120 characters cut to 96 with `~` and 16 hex characters of its hash; a second history of one id is `~2`); the list writes nothing, gives a held file as `busy` without waiting, and orders ties by file name; a tab without a board file looks at the list again at each load; a save against a base while the tab holds no file is refused as changed outside without asking the server; a tab on a new board learns the device from `GET /api/vault`.

**The recording now runs in both places.** The two other boards are in the folder from the start, with and without the photo as each test needs. Still left to the first shape: 7 unit tests that delete `boards/` and `assets/`, and the tests of the first copy, which are about a folder with no board. Per place 264 unit tests run, 234 with the two boards; 46 browser tests per place, up from 42.

**Breaks made on purpose (implementer), each restored:** a save written to the first board file in name order fails 149 tests; a save appended to another board's history fails 5 (the recording cannot see this one, since the other boards are never opened; the tests of the rules do); a first save to `new` that removes images the new board does not name fails 312; a load that answers with another board's revision fails 147; saves to different boards made to wait for each other fails 1 (B38); `new` sent twice making two files fails 13; a name starting with a dot in the list fails 1.

**By hand (implementer).** A folder of three boards, one with an image: the page opened the first by name; renaming it changed that board's file and this computer's record of it; the other two files and the image kept their bytes and times of last writing, and nothing under `.yuriful` names them.

**What a person could meet that the rules do not cover,** for the owner:

- Of the two new boards of point 1, the page opens "Untitled board 2" after a reload, because that file comes first by name; the other cannot be reached from the page until step 3c.
- A board taken away outside while its tab reloads: the tab quietly opens the next in name order.
- The list is ordered by when a board last changed; the tab opens the first by file name. Step 3c replaces the second with the board this browser opened last.

## Review of 3a

### First review, by using it

**Reviewer:** Sol (GPT-6.2, xhigh) on Windows, in its own copies of `d345ce26` and of the commit before, in Chromium, reading every file under `boards/`, `assets/` and `.yuriful/` with its hash and time of last writing after each step.

**What held.** Five boards made on the canvas and gathered in one folder: over nine saves on two of them (a note, an image, a frame, an undo), each save changed only its own board, its own copy and its own history, and one new image where one was added; the three other boards and all five first images kept their hashes and times. Reloading, closing and reopening the tab, and restarting Yuriful kept the work. The two histories replayed exactly. A file renamed outside kept its history; renamed and retitled, it gained one line credited to the other computer. A rename or removal of the open board's file while the tab was open refused the next save as changed outside, and the edit stayed in the tab until reload. Two files of one id got a history each. Files that are not boards, dot-files and folders with a board's ending were left out. A file held open on Windows was `busy` in the list, opened read-only, and recovered with Reload or Retry once let go. With one board's file held, a save to another board answered in 12 ms. The first copy and "Copy it here too" each made one board, one image and one history line, also with two tabs racing; a folder that already held a board offered no copy at load. Coming from the build before: the board opened, the first edit saved, the old history was left byte for byte and a new one begun; the old build then opened and saved the same folder again. Browser storage, the refusal of a folder that is not Yuriful's, the refusal of a second start, and the reading command on the five-board folder while Yuriful ran were as before.

**Findings, with the coordinator's priority.**

| # | Finding | Priority | Why | What was done |
| --- | --- | --- | --- | --- |
| 1 | With "Copy it here too" left showing in one tab, a board is started and saved in a second tab on the same empty folder; pressing the button in the first then copies anyway. The folder holds both boards, each with its history; the page opens the one first by name | Low | Needs an empty folder, a browser that has copied before, two tabs, and the button pressed after working in the other tab. Nothing is lost: both boards are in the folder, and the copied board is also still in the browser. It does go past B40 (a copy only while the folder holds no board), by a rare path | Dismissed; known limit in the README. The reviewer called it medium |
| 2 | The answer to a new board's first save is lost, and before the next save another program holds the new file open: the next save makes a second file with the same board id | Low | Two things going wrong at once. Both files stay; without the held file the lost answer recovers into one file | Dismissed; known limit in the README |
| 3 | Two tabs on an empty folder make "Untitled board" and "Untitled board 2", and after a reload the page opens "Untitled board 2", which comes first by file name. The plan and the README said the first one opens | Low | The behaviour is the rule (first by file name) until step 3c; the sentence was wrong, and a person gets no hint that the two tabs are two boards | Sentences corrected in the README and here. Nothing in the app changed |
| 4 | The README said that after another tab copies, an edit in the first tab turns it read-only. It now saves as a board of its own | Low | A sentence left from the single board; the behaviour is B4 | Sentence corrected |
| 5 | Expected behaviour said an image sent the old way is answered 404; it is 400, as the plan settled | Low | The coordinator's own slip in the document | Sentence corrected |

Nothing above low. The second review, which reads the code and tries to make one board's save reach another board, follows, because this step changes how everything is saved.

### Second review, of saving side by side

**Reviewer:** Sol (GPT-6.2, xhigh) on Windows, in its own copy of `d345ce26`, with scripts against Yuriful's routes, Edge, and the real command for stopping. The first attempt was stopped by the provider after about six and a half minutes, its content flagged as a possible security risk; one reworded continuation in the same copy finished the work and reran what the first had left unconfirmed.

**What held.** A board file renamed, replaced under the same name, or swapped with another while its tab was open: the next save from the tab was refused as changed outside, the tab went read-only, and the boards kept what was saved. A file taken away and put back byte for byte before the save accepted the edit. After a first save that was refused, the next request still made a new board; after a first save whose answer was lost, the next request named the lost revision and landed in the same file. After a plain rename outside, the answer carried the new file name and the next edit went there. A tab holding no file took up another tab's board at a later load, and its old empty board could not be saved over it. Stopping Yuriful waited for saves under way on two boards and for a third queued behind them, and all three histories replayed afterwards. With two first saves held open on Windows, the three-second limit for stopping ran out before a third began: the two saved boards were whole, and the third was still in its tab to be sent again.

**Findings, with the coordinator's priority.**

| # | Finding | Priority | Why | What was done |
| --- | --- | --- | --- | --- |
| 1 | A new board's first save is paused after its file is placed and before its first history line; a second client opens that file and saves in the gap. The history then holds the lines out of order and can no longer be replayed, also after a restart. The board file is right | Low | Needs another client to find, open and save a board in the few milliseconds between two writes of its first save. Nothing shown to a person reads the history yet | Dismissed; known limit |
| 2 | A board's file is moved, and a different board is put under its old name (or two boards swap names) outside Yuriful. The moved board starts a new history; its earlier lines stay on disk under the old one | Low | Takes moving files by hand or a sync tool doing both at once. B24 as written covers only an old name left empty, so this is a gap in the rule and not a breach of it. A plain rename carried the history | Dismissed; known limit. An alternative for the owner is below |
| 3 | Two files hold one board id, the answer to a first save is lost, and the file is renamed: the retry is taken for the other file, which gets the history, and is refused as changed outside. Both files keep their bytes; the next edit stays in the tab | Low | A sync conflict copy and a lost answer at once | Dismissed; known limit |
| 4 | With two files of one id, `histories.json` is lost: the one opened first takes the main history | Low | Needs the list of histories removed by hand while a conflict copy exists. Every history file stays on disk | Dismissed; known limit |
| 5 | Two tabs on an empty folder. The first presses "Copy it here too" and the request fails before reaching Yuriful; the second copies; the first then edits its empty board. That edit is saved over the copy, because both tabs made the same id for the copied board. Once the second tab has saved anything more, the first is refused and the copy keeps its work. After a copy refused for a full disk, the first tab's next edit goes read-only | Low | A request on this computer failing before it arrives, with two tabs, on an empty folder, in a browser that holds a board. The original is still in the browser and in the history, so nothing is gone | Dismissed; known limit in the README |
| 6 | A tab closed while the first save of a new board is still under way keeps an edit made since only in the tab | Low | The browser showed its warning before leaving, which is what rule 36 promises. The first save takes milliseconds | Dismissed |
| 7 | A folder made under the name of a board file Yuriful has opened: that board answers 500, and Yuriful does not start on the vault again until the folder is moved away. The boards keep their bytes | Low | Somebody has to make a folder named like a board file | Dismissed; known limit |
| 8 | A write of `histories.json` that failed is not tried again once the obstacle is gone | Low | Needs something in the way of that one file. The board and its history lines were whole and replayed | Dismissed |
| 9 | On Windows a file renamed only in the case of its letters, while a save is waiting on a held file, gets its old name back | Low | A rename by hand during a held save. An edge of rule 35; nothing lost | Dismissed |
| 10 | Boards whose ids are `constructor` or `__proto__` get history files named with `~2` though nothing is duplicated | Low | Yuriful never makes such an id. Both histories replayed | Dismissed |

Nothing above low: **the review of 3a is closed.** The reviewer gave no labels; it called finding 1 the strongest.

**Areas that came up more than once, all at low.** The first copy with two tabs on an empty folder drew a finding in each review (finding 1 of the first, finding 5 here). Which history a file follows when two files share an id, or when names are reused, drew findings 2, 3 and 4 here. Neither is above low, so nothing is to be simplified yet; a finding above low in either goes to the owner.

**For the owner: an alternative to B24's wording.** B24 carries a history to a renamed file "while no file of that name is left". It could instead carry it whenever the file under the old name is no longer that board, that is, holds a different id. This would cover finding 2 and a case two computers can produce once step 3b renames files: a board left as "Untitled board" here is titled on another computer, a new board is started there, and both arrive together. It adds one condition to the choice of history and the tests of it, with a review of saving. Not built; step 3b is briefed with B24 as written, and its own renames tell the history directly.

### The pass on a Mac

It waited until the branch could be pushed; on 7 December the owner allowed pushing the unfinished branch for this.

**Reviewer:** Sol (GPT-6.2, xhigh) on `seoyeon` (macOS 27.2.1, arm64, Node 22.23.5, npm 10.9.9, Playwright's Chromium), in a scratch clone of `0e17d278`, on ports 5180 to 5189, with a new browser profile. It covered step 3a and, of Slice 4, the stored sizes, the reading command and the agent tools.

**What held.** Five boards made on the canvas and gathered in one folder, among them "Café références", one titled in Japanese, "Album: rev 2?" and two that share a title: on the two that were edited (a note, an image, a frame, undo, redo) each save changed only that board, its own copy and its history, and the image added; everything else kept its hash and its time of last writing. Reload, close and reopen, and restart kept the work, and both histories replayed to the saved files. The list gave the five rows most recently written first, and left out dot-files, a folder and a loose text file. A file name with an accent stored either way was listed, loaded, saved and opened again by the name the list gave. A file renamed while Yuriful was stopped, also in the case of its letters only, kept its history. Renamed while its tab was open, the next edit said "changed outside Yuriful" and wrote nothing; a reload opened the renamed file and its history carried on. `boards/` and `assets/` copied into a new folder opened, with only new state of this computer made. Two tabs on an empty folder made two boards, as the README says. Stopped in the middle of typing, by either signal, the saved part was on disk and the rest was saved from the open tab after the restart; a second start on the folder was refused. The reading command gave the same with Yuriful stopped and running, took names with and without the ending, by title, in another case and with the accent typed either way, and refused the shared title with both files. All five agent tools matched the command, and the process ended with its input. In all five fonts each text's stored height was within 0.01 of what the page drew; a reload rewrote nothing, and editing one card changed only that card's record.

**Checks there, each run once:** lint, typecheck and build passed. Unit tests: 3,435 passed, 2 failed, 73 skipped. Folder browser tests (`e2e/vault*.spec.ts`, `copyOffer`, `firstCopy`, `leaveSettles`): 170 passed, 21 failed, 3 skipped.

**Findings, with the coordinator's priority.**

| # | Finding | Priority | Why | What was done |
| --- | --- | --- | --- | --- |
| 1 | A save or image over the size limit is refused before the whole request is read, so on macOS the sender can see a broken connection and not the refusal. The 2 failed unit tests are this, once in each shape of the recording | Low | The limit is 64 MiB for a save and 512 MiB for an image. The next request is answered and the folder is unchanged. Already found by the Mac pass of Slice 2 and recorded there | Dismissed; known limit |
| 2 | The 21 failed browser tests are 7 tests in 3 shapes that press Control+A to select what is in a field. In Chromium on a Mac that moves the caret to the start; Command+A selects | Not a fault of the app | The same steps with Command+A gave what each test expects | Recorded. The tests assumed the Windows key. Changed on 8 December 2026, on the owner's word: see "The select-all key in the browser tests" below |

Nothing in the app above low. Two things that differ from Windows and are as the rules say: a board file another program holds open is saved over without a "busy" notice (rule 17 is about Windows), and the reading command keeps double quotes inside a frame's name when run through npm.

### The select-all key in the browser tests

On 8 December 2026 the owner asked for finding 2 to be fixed. Tests only, by Opus; nothing under `src/` or `server/` changed.

**What changed.** `e2e/helpers.ts` names the key once: `SELECT_ALL`, which Playwright (1.65.1) presses as Control+A on Windows and Linux and as Command+A on a Mac. Every press in the browser tests that means "select all" goes through it: 98 presses name it directly, in 22 spec files, and 34 steps in the step lists of `dom-editing.spec.ts` and `text-engine-parity.spec.ts` stay written as `Control+a` and are translated where they are pressed (`asPressed`), because that written form is what the frozen references store and hash (the 32 in `dom-editing`) and what a model running in the page reads (the 2 in `text-engine-parity`). No file under `e2e/fabric-reference/` changed. No press tested the Control key itself, so none was left as it was.

**Decisions the coordinator took.** (1) The change covers every select-all press in the browser tests, not only the four behind the seven failed tests, so that the key is named in one place; on Windows every test presses what it pressed before. (2) `e2e/fabricReference.ts` says the code that performs a paired script is not to be edited. The press lines of the step runner in `dom-editing.spec.ts` were edited, to call `asPressed`. Taken as within what that sentence protects: on the system the references were recorded on, the key pressed is the same, and the inputs and their hashes are untouched.

**Checks.** By the implementer: lint, typecheck, and the six spec files most touched (129 passed). With `SELECT_ALL` set on purpose to a key that selects nothing, 9 tests failed in `leaveSettles` and `vaultSizes` (3 tests in each of the 3 shapes); restored. By the coordinator on the merged tree: lint, typecheck, the unit tests (158 files, 3,831 passed, 48 skipped) and the whole browser suite (943 passed, none failed, in one run).

**On a Mac, and the review.** Sol (GPT-6.2, xhigh) on `seoyeon`, in a scratch clone of `7e3f9aea` pushed for this on the owner's word, ran the folder tests once and read the commit. Folder tests: 190 passed, 1 failed, 3 skipped (the three are the Windows-only test of a held file). Every run in `firstCopy`, `leaveSettles` and `vaultSizes` passed, so the seven tests of finding 2 now pass on a Mac. It found no select-all press missed or wrongly changed, no key that differs on Windows, and nothing translated that is recorded or compared.

| # | Finding | Priority | Why | What was done |
| --- | --- | --- | --- | --- |
| 1 | The one failure: "rules 18, 26: panning and zooming leave the board file and history byte-unchanged", in one of its three shapes. The test measured a card's width while the readout already said 156% and the card was still drawn at 125% | Low | No key is pressed before it fails; the test reads the width without waiting for the canvas to draw. Once in the two Mac runs of this set, never in the runs on Windows. A test's timing, not a fault a person meets | Dismissed; recorded here as a test that can fail by timing |
| 2 | The step that commits an input-method composition presses its key as written, without `asPressed` | Low | No such step presses select all today | Dismissed |
| 3 | Two tests would still pass if select all did nothing: one in `interleaving` clears the selection straight away and selects by clicking; the first replacement in the reflow test of `vaultSizes` would pass with the new text put beside the old (its second replacement checks the saved text exactly) | Low | They were so before this change, and other tests of the same presses do notice | Dismissed |
| 4 | Two sentences in the documents: the plan gave the recordings as the reason for all 34 written steps, where 2 are read by a model in the page; the engineering reference said Control+A goes to the start of the line, where in Chromium on a Mac it is the start of the paragraph | Low | Wording | Both corrected |

Nothing above low: the change is closed.

**Other keys written for Windows, left as they are.** The implementer listed them by file and line: copy, cut and paste (Control+C, X, V), which on a Mac only Command triggers; undo and redo inside an edited text or a field, where the editor takes Command only on a Mac (on the canvas the app takes either key); Control+Home, End and arrows; and a click with Control held, which a Mac may take as a right-click. Apart from the folder tests, the browser suite has not been run on a Mac and is not expected to pass there. Making it pass is a larger change to the tests, and one that reaches the paired scripts; not asked for.

## Settled while 3b was built

Built by Opus from the tests of its rules (60, by Neon), on `4623e162`; brought onto the commits since with a three-way merge that needed nothing settled by hand. Checked by the coordinator on the merged tree: lint, typecheck, build, the unit tests (154 files, 3,642 passed, 48 skipped), and the whole browser suite (943 passed, none failed, in one run). With the renaming of a file after a change of title switched off on purpose, 96 tests in 12 files fail; restored.

**How it is built.** One rule says whether a file's name is right for a title (`isNamedAfter`, on `boardFileName`). After every save that is written, `followTitle` renames the file, moves the board's waiting line to the new name and points the index of histories at it. `forBoard` finds the board a save or image is for: the named file first, then by id; it runs the save in that file's waiting line. Rename goes through the ordinary save path; duplicate reuses the code that names a new board; delete and restore move files with a retry while another program holds one. The bin holds `<time> <name>.board.jsonl` with `.history.jsonl` and `.copy.jsonl` beside it.

**Decisions the implementer made,** each taken by the coordinator as within the plan:

1. After a save the rename is tried once, without the two-second wait; a file another program holds keeps its name until the next save that writes (B21).
2. A save that carries an id, to a name that now holds a different board, when that id is in no file: "changed outside". It never writes to the board that holds the name.
3. A file from a newer Yuriful is refused as newer before any lookup by id, as before this step.
4. Two deletions of one name within a second: the second is stamped a second later.
5. Delete and restore check that the name is free and then move the file. Another program making that name in between is accepted, as it already is for a new board.
6. A duplicate copies the original's lines after the first exactly; if that does not read back as a board it writes the board afresh.
7. Deleting a board this computer never opened first records its first-open line, then moves it to the bin.
8. A deleted board that could not be read has no id, so its history is not brought back by a restore; it stays in the bin and goes with the 30 days.
9. Restoring a bin name that has no time in front answers 409, not 400.
10. Renaming a board that names an image missing from `assets/` is refused as it cannot be saved, with "An image on this board is not in assets." A board in that state opens read-only today.
11. The clock of the `now` option is used for the times in the history, in the bin, for the 30 days, and for the file's time after restore and duplicate.
12. A file name stored with its accents apart is compared after putting them together, so it is not renamed for nothing.

**Tests changed, with the reason.** In the new tests: three set-ups gained an empty `boards/` folder (a folder with only `assets/` is not a Yuriful folder), and three refusal tests open the board once before taking their snapshot (the first opening writes a history line, as settled in 3a). Changed to B20, because they said a later change of title leaves the file's name: the W1/W2/W4 store test in `vaultCannotWrite.rules.test.ts`, rule 22f in `vaultHistory.rules.test.ts`, rows 1 and 4 of `vaultRequests.rules.test.ts` (four loads go through a new store), and R1 in `vaultTab.test.ts`. **One test now covers less:** the contract test "a board changed since this tab loaded / load" keeps the title in its second save, because a load does not follow a renamed board until step 3c; the case it used to cover is to be restored there.

**Breaks made on purpose (implementer), each restored:** a rename that leaves the history under its old entry fails 3 tests; a delete that leaves the history outside the bin fails 6; the 30 days compared with "more than" fails 6; the lookup by id switched off fails 66 in 15 files; a duplicate that keeps the original's id fails 6; a rename that does not wait for a save to the same board fails 3.

**By hand (implementer),** on a new folder: a title typed in the page saved `First title.board.jsonl`; retitled "Album: rev 2?" it became `Album rev 2.board.jsonl` and the index of histories followed; a text added afterwards was saved into the renamed file. Through the routes: duplicate, rename of the copy, delete (file, history and copy in the bin, the list showing it), restore (back with its history, the bin empty), and after deleting again a save to the old name answered 410.

**What a person could meet that the rules do not cover,** for the owner:

- Until boards have addresses, Reload in a tab told "changed in another tab" opens the first board by file name. Since a board's file now follows its title, retitling can change which board that is.
- Point 10: a board with a missing image cannot be retitled from the list. Step 3c has to show that sentence, or not offer Rename for it.

## Review of 3b

### First review, by using it

**Reviewer:** Sol (GPT-6.2, xhigh) on Windows, in its own copy of `6f357894`, in Edge with new profiles, reading every file under `boards/`, `assets/` and `.yuriful/` with its hash and time of last writing after each step.

**What held.** Titles with characters a file cannot hold, a change of case only, a name another board has, "???", a cleared title and an accent each gave the file name the rules say. A long title typed slowly renamed the file once, when the field was left; the same title typed again wrote nothing. Edits after a rename landed in the renamed file; reloads and restarts kept the board, its images and one history that replays to the file. A file renamed by hand, with Yuriful running and across a restart with the tab still open, was followed. A rename brought into a second folder kept that computer's history. Two browser profiles each kept their own pan and zoom through a rename. The reading command showed the new names and wrote nothing. A second tab was told "changed in another tab" after a retitle; with two tabs retitling at once, an image being sent and a note not yet saved, the save that won was whole; Reload opened the first board by file name, as the README says. Delete made the open tab read-only at its next edit, also when it still held an older file name. Restore survived a restart with its history; a restore onto a taken name got a number. Duplicates, and copies of copies, had histories of their own and shared the original's image files; editing one left the other's files alone. Bin entries 31 days old went, with their history and copy, at start and at a load of the list; one 29 days old stayed. A folder whose only boards are in the bin opened an empty board, copied a browser board at first use, and offered "Copy it here too" afterwards.

**Findings, with the coordinator's priority.**

| # | Finding | Priority | Why | What was done |
| --- | --- | --- | --- | --- |
| 1 | A browser board is copied into an empty folder, that copy is deleted, the board is copied again with "Copy it here too", and the first copy is then restored. Both files hold the same board id, so each browser keeps one pan and zoom for the two. Before the restore, a note typed in the first copy's still-open tab was saved into the second copy | Low | Takes copying the same browser board twice into one folder with a delete between and a restore after. Nothing is lost: both files and both histories are whole, and the two copies were the same board when the note landed. The id of a copied board is made from its content so that two tabs racing to copy make one board (3a) | Dismissed; known limit in the README |
| 2 | The README and the plan's example said that when another program holds the board file a new title is saved under the old file name. On Windows such a hold stops the save itself: the tab says "Couldn’t save", and Retry after the program lets go saves and renames together. B21's case came only when the hold began between the write and the rename | Low | The app does what rule 17 has said since Slice 2 for any save to a held file; the sentences were wrong | Sentences corrected in the README, Expected behaviour and the example row. Nothing in the app changed |

Nothing above low. The first copy has now drawn a low finding in three reviews running (two of 3a, this one); none was above low, so nothing is to be simplified yet. The second review, which reads the code and tries to make saves, renames and the bin get in each other's way, follows, because this step changes how everything is saved.

### Second review, of saves, renames and the bin happening together

**Reviewer:** Sol (GPT-6.2, xhigh) on Windows, in its own copy of `4b9dd50d`, by writing and running 45 tests of its own against the real store with temporary folders, requests made to overlap and steps made to fail, and against the tab's store with a stand-in for the server. The first attempt was stopped by the provider after two minutes, its content flagged as a possible security risk; one reworded restart in the same copy did the work.

**What held.** Two boards exchanging titles, and a rename, a new board, a restore and a duplicate all wanting one name, kept separate files and histories that replay. A save sent to a name another board had taken found its own board by id. A retitling save whose answer was lost and which was sent again landed once, and the next save used the new name. After a "deleted" answer the tab's store stopped its timed, manual and closing saves. With Yuriful out of reach it kept waiting and trying as rule 29 says. Two deletes of one board at once, and two restores of one entry at once, gave one success. A bin entry stayed with all three files one millisecond before its 30 days and went at the 30 days. A save interrupted between its write and its rename opened and saved afterwards. A restart finished removing what an interrupted clearing of the bin had left.

**Findings, with the coordinator's priority.**

| # | Finding | Priority | Why | What was done |
| --- | --- | --- | --- | --- |
| 1 | A delete waiting in a board's line while the save ahead of it renames the file still asks for the old name. It fails with an error and the board stays. If a new board takes the old name before the delete runs, the delete moves that new board to the bin | Low | Needs a delete pressed in one tab in the milliseconds a retitle from another tab is being saved; the second case also needs a third thing in the same instant. Nothing is lost: the board that stays is whole, and the one in the bin can be restored | Dismissed; known limit in the README |
| 2 | Yuriful stops between the two halves of a restore, or the history cannot be moved: the board is back and takes edits, with a new history. Its earlier history stays in the bin and is removed with the 30 days. In the second case the restore said it had worked | Low | Needs the program to stop between two moves of a file, or a refusal to move a file under `.yuriful/` that nothing else uses. The board as it was saved is whole; what goes, a month later, is this computer's record of its earlier states, which nothing shows a person yet. **The coordinator was unsure whether this is the one exception (a rare finding that destroys saved work for good) and took low**, because the saved board is not what is lost | Dismissed; known limit in the README. An alternative for the owner is below |
| 3 | Yuriful stops between the two halves of a delete (the board moved, its history not), and another board then takes the name: the two boards' histories on this computer end up attached to the wrong boards. Both board files stay whole | Low | Needs the same instant as finding 2, then a name taken before the restore | Dismissed; known limit in the README |
| 4 | A save that finds its board by id and waits behind a delete of it is answered "changed outside" where B32 says "deleted" | Low | A save and a delete of one board overlapping within milliseconds, after a rename. The edit stays in the tab either way; only the sentence differs | Dismissed |
| 5 | With two files of one id, a retitling save of the conflict copy whose answer is lost is refused when sent again, because the lookup takes the other file | Low | A sync tool's conflict copy and a lost answer at once. Both boards and histories stay whole and the edit stays in the tab. The same pair of things as finding 3 of 3a's second review | Dismissed |
| 6 | A board is deleted and restored, and a second board of the same name is deleted within the same second: its bin entry gets the first one's name, so a restore asked for from a list loaded before brings back the second | Low | Five actions inside one second | Dismissed |
| 7 | While old bin entries are cleared, a held board file stays listed after its history has gone, and restores with a new history; a restore that crosses the exact end of the 30 days is answered with the wrong refusal | Low | Needs another program holding a file in Yuriful's own bin at the moment of clearing | Dismissed |

Nothing above low: **the review of 3b is closed.** The reviewer led with findings 1 and 2.

**Areas that came up more than once, all at low.** What happens with two files of one id and a lost answer (3a's second review, and finding 5 here). Delete and restore being several moves (findings 2, 3 and 7). Neither is above low; a finding above low in either goes to the owner.

**For the owner: an alternative for findings 2 and 3.** When Yuriful starts, it could finish a delete or a restore that was left half done: a history in the bin whose board is back in `boards/` would be brought back, and a history left outside the bin whose board lies in it would follow it there. It adds a repair step at start with its tests, and a review of saving. Not built.

**The owner's answer, 8 December 2026: leave it.** Three ways were put to them: leave it as a known limit; the repair step above, which looks at where the files lie; or writing down a delete or a restore before its first move and finishing it at the next start. They chose the first: "as long as the board can be recovered that's the most important part". The board always can be. What can go, in those rare moments, is this computer's history of it, which the spec plans to use later (versions, and bringing back a card changed outside Yuriful); the question is worth asking again when that work is planned.

## Settled before the tests of 3c were written

By the coordinator, on `d00ac986`. Step 3c is taken in two commits, because together they would pass the 1,500 lines a step is held to: **3c-1, seeing and opening boards** (B1 to B15, the reload that follows a board by its id), and **3c-2, managing them from the list** (B23, B27 to B36 on screen, B32's link, what a refused action shows). 3c-2 starts when the review of 3c-1 is settled. The look of the list page was drawn for the owner on 7 December 2026 and approved as drawn on 8 December 2026 ("No changes needed there"). The drawing is `docs/agent-canvas-board-list-drawing.html`: six states, which the page is built to. Nothing below depends on the look. The points below are for 3c-1.

1. **Pure functions,** in `src/model/boardAddress.ts`, so that the rules can be tested without a browser:
   - `addressOf(file)`: `/b/` and the file's name without `.board.jsonl`, each character an address cannot carry written as `encodeURIComponent` writes it (a space is `%20`).
   - `placeOf(pathname)`: `{ kind: 'root' }` for `/`, `{ kind: 'list' }` for `/boards`, `{ kind: 'new' }` for `/new`, `{ kind: 'board', file }` for `/b/<name>` with exactly one part after `/b/` (`file` is the decoded name with `.board.jsonl` added), and `{ kind: 'unknown' }` for anything else, a name that cannot be decoded included.
   - `landing(rows, lastId)` (B2): `{ kind: 'board', file }` when a row has the id `lastId`; `{ kind: 'new' }` when there are no rows; otherwise `{ kind: 'list' }`. Deleted boards are not rows (B40).
   - `whenChanged(changed, now)` (B8), both in milliseconds, read in the browser's own time zone: the same day is `today 14:02` (24 hours, two digits each); another day of the same year is `3 Dec`; another year is `3 Dec 2025`. Months are Jan, Feb, Mar, Apr, May, Jun, Jul, Aug, Sep, Oct, Nov, Dec. `dayOf(at, now)` is the same without the time (`today`, `3 Dec`), for Deleted boards in 3c-2.
   - `showsFile(rows)` (B9): the files of the rows whose title, exactly as written, is also another row's title.
2. **An address names a board when its name is exactly a listed file's name,** capitals included. `/b/moodboard` beside `Moodboard.board.jsonl` is B5, on every system: on Windows and macOS the file system would open the file under the wrong spelling, and saves would then go to a board under two names.
3. **What the page does when it opens in a folder.** It asks for the list first, then by place:
   - `root`: the result of `landing`; the address is replaced, so Back leaves Yuriful (B2).
   - `new`: a new board (B4). In a folder with no board the first copy and "Copy it here too" are offered as today (B40).
   - `board`: the board, when listed. When not listed: point 5; failing that B5, the list with the sentence above it, the address left as typed so that it can be corrected, the tab titled "Boards · yuriful".
   - `list`: the list.
   - `unknown`: the list at `/boards`, the address replaced.
   Without a folder (`npm run dev`) none of this applies: every address shows the browser's own board, as today.
4. **What this browser keeps.** The last board (B3): `localStorage` key `yuriful.last.v1.<vault key>`, holding the board's id; set when a board has loaded and when a new board's first save is answered. The tab's own board: `sessionStorage` key `yuriful.tab.v1.<vault key>`, holding `{"id":"…","file":"….board.jsonl"}`; set at the same moments and whenever a save's answer carries a new file name. A browser that refuses either store works without it: `/` opens the list, and a reload does not follow.
5. **A reload follows the board (from the owner's answer of 7 December).** When the address names a file that is not listed, and the tab's own board is remembered under exactly that file name, and a listed board has the remembered id, the page opens that board and replaces the address with its own. An address typed into a tab that remembers another board is not followed: it is B5. A name that is listed opens the board of that name, whatever the tab remembers.
6. **The address changes in place** (`history.replaceState`, no load): after a new board's first save (B4), and whenever a save's answer carries another file name (B20). The tab's title follows the board's title as today (B7).
7. **The list page, as the tests find it.** Whatever it looks like:
   - the tab's title is "Boards · yuriful"; a heading of level 1 says "Boards";
   - a link named "New board" goes to `/new` (a link, so that it opens in a new tab like any other);
   - the boards are a list (`role="list"`, named "Boards"), one item a board, in the order `GET /api/boards` gives when sorted by `changed`, newest first, the same moment by file name;
   - in each item, a link named by the board's title (by its file name when it cannot be read, is from a newer Yuriful, or is held), going to `addressOf(file)`; the words of `whenChanged`; the file name as text when `showsFile` names it; and for a board that is not `ok` the words "can’t be read", "saved by a newer Yuriful", or "open in another program";
   - with no boards, the text "No boards yet." and no list (B13);
   - when the list cannot be loaded, the text "Can’t reach Yuriful. Reload to try again." in place of the list, and no New board link (B15);
   - the sentence of B5 above the list, `<folder>` being the folder's name as the header shows it;
   - it is loaded again each time the tab becomes visible (B14).
   The button that opens a row's actions belongs to 3c-2 and is not on the page in 3c-1.
8. **The server** gives the app's page for `/`, `/boards`, `/new` and every `/b/…` to a browser asking for a page (B1), and still nothing else outside `/api/` that rule 28 does not allow.
9. **Tests that open a folder's page.** Until now a tab opened the first board by file name. From this step a browser test opens its own board's address, or `/new` when its folder has none; the helper in `e2e/vaultProcess.ts` does that, and the second shape still hands the tab a list without the two other boards. The contract test narrowed in 3b ("a board changed since this tab loaded / load") is restored with point 5.

**For the owner,** small ones taken: capitals count in an address (point 2); a date from another year shows its year (point 1); an address that is none of Yuriful's goes to the list (point 3); a wrong board address keeps what was typed (point 3); a file another program holds is listed as "open in another program" (point 7).

## Settled before the tests of 3c-2 were written

By the coordinator, on `57f6fbaa`, while the owner was away (8 December 2026: "treat the codebase as if its your own"). Step 3c-2 puts on the list page what step 3b built on the server: Rename, Duplicate and Delete on a row, Deleted boards with Restore, what a refused action shows, and the link in the sentence of B32. It is built to states 2, 3 and 5 of the drawing the owner approved (`docs/agent-canvas-board-list-drawing.html`). The rules are B10, B11, B23 and B27 to B36; the points below are what they leave open. Those that change what a person sees are listed again at the end for the owner to overturn.

1. **Which actions a row offers** (B10), as a pure function `rowActions(state)` in `src/model/boardAddress.ts`, in this order: a board that is `ok`: `rename`, `duplicate`, `delete`; one `busy` (another program held the file when the list was read): `duplicate`, `delete`; one `unreadable`: `delete`; one `newer`: none. A held board has no Rename because the list could not read its title, and a field holding its file name would rename it by accident.
2. **The button and its menu, as the tests find them.** A row that offers an action has a button named "Actions for `<name>`", `<name>` being what the row's link is named, with `aria-haspopup="menu"` and `aria-expanded`. A row that offers none has no button. A click, Enter or Space on it opens a `role="menu"` holding one `role="menuitem"` for each action offered, named "Rename", "Duplicate" and "Delete", with the first focused. Down and Up move through them and stop at the ends; Enter or a click does the action and closes the menu; Escape closes it and puts the focus back on the button; a click outside, or Tab, closes it. One menu is open at a time. Neither the button nor anything in the menu opens the board, though the whole row is a link (B11).
3. **One thing at a time.** While an action waits for its answer, every Actions button and every Restore is disabled. While a title is being edited or an action is waiting, the list is not loaded again by a return to the tab (B14); it is loaded when that ends. After every answer, kept or refused, the list is loaded again, so the page shows what is in the folder; when there is no answer at all it is not, and the rows stay.
4. **Rename in place (B23).** Rename replaces the row's link with a text field named "Board title", holding the title, all of it selected, with the focus; under it stand the words "Enter to keep · Esc to cancel". Enter keeps. Escape cancels. Leaving the field keeps, as leaving the name on the canvas does (B22). What was typed is put through the rule the name field uses (`normalizeTitle`); when that gives the title the board already has, nothing is sent and the field closes. Otherwise one `POST /api/boards/<file>/rename` with `{ title }` is sent, the field is disabled until the answer, and the row then shows the new title, first in the list, with the focus on its link. The file follows the title on the server (B20); the list shows whatever file the answer names.
5. **Duplicate (B35, B36)** sends `POST /api/boards/<file>/duplicate`. The copy is then first in the list, is not opened, and its link has the focus. Nothing is said at the foot.
6. **Delete (B27)** asks nothing and sends `POST /api/boards/<file>/delete`. The row goes. At the foot of the list a notice (`role="status"`) says "“`<name>`” was moved to Deleted boards." with a button "Restore", which has the focus. That Restore sends the restore of point 8 for the bin entry the delete answered. The foot holds one thing at a time: a later notice or refusal takes its place, and so does a kept action that says nothing. The notice is not kept over a load of the page; it stays through the list's own reloads.
7. **Deleted boards (B29).** When the list's answer holds deleted boards, a button "Deleted boards" stands after the rows, `aria-expanded="false"` at each load of the page. Open, it shows a list (`role="list"`, named "Deleted boards") in the order the server gives, most recently deleted first; each item has the title, the day it was deleted as `dayOf` writes it ("today", "19 Nov"), and a button named "Restore `<title>`"; under the list the words "Kept for 30 days after deleting." It stays open or closed as the person left it while the page lives. With an empty bin there is no button. A folder whose only boards are deleted shows "No boards yet." and then Deleted boards.
8. **Restore (B30)** sends `POST /api/bin/<bin>/restore`. The board is then first in the list with the focus on its link, under the name its title gives now. Nothing is said at the foot, and a delete notice standing there goes.
9. **An action that could not be done (B34, state 5 of the drawing).** The board stays where it was, and the reason stands at the foot (`role="alert"`), where the delete notice would be. The words come from one function, `actionRefusal(answer, shown, folder)` in `src/persistence/listActions.ts`, where `shown` is the row's file and the name its link had, and `folder` the folder's name as the header shows it:
   - `busy`: "`<file>` is open in another program. Close it there, then try again." (`<file>` from the answer.)
   - `cannot-write`: the sentence `cannotWriteSentence` gives, followed for `permission` by "Check the folder’s permissions, then try again." and for `full` by "Free some space, then try again."; for `other` the sentence alone. These are the sentences of rule W4 with "try again" where a save says "Retry", since the list has no Retry button.
   - `conflict` and `deleted` (the board is no longer in `boards/`: another tab deleted or the file was taken away since the list loaded): "“`<name>`” is no longer in `<folder>`." For a restore whose bin entry has gone: "“`<title>`” is no longer in Deleted boards."
   - `newer`: "`<file>` was saved by a newer Yuriful."
   - `unstorable`: the answer's own words when it has them, as a refused save shows them ("An image on this board is not in assets."); otherwise, and for `bad-request`: "That couldn’t be done."
   - no answer at all: "Can’t reach Yuriful. Reload to try again." (the sentence of B15). The rows stay as they were.
   After a refusal the focus is on the Actions button of the row acted on, or on "Deleted boards" for a restore, when they are still there. *Changed after the review of step 4e (rules G1 to G4 in the Slice 4 plan): the focus goes to the places points 4 to 9 name only when it is on nothing as the answer comes; a field, link or button the person has meanwhile put it on keeps it.*
10. **The link of B32.** In a tab that went read-only because its board was deleted, the words "board list" in "This board was deleted. Restore it from the board list to keep working on it." are a link to `/boards`. The sentence is unchanged. Following the link is leaving the tab as it is today for a read-only board.
11. **What the rules already settle and the tests must show on screen,** with two tabs: a board renamed in the list while it is open in another tab with an edit waiting is refused there at its next save as changed in another tab (B23, rule 34), and Reload opens it under its new name; a board deleted in the list while open in another tab shows the sentence of B32 there at its next edit, a reload of that tab is B5, and after Restore in the list a reload opens the board again; a copy made while the original has an edit waiting in a tab does not hold that edit (B36); a deleted board's images are still in `assets/` (B28); a restore under a name taken since gets a number (B30).
12. **Nothing here applies without a folder:** the plain dev server has no list.

**For the tests.** Unit tests of `rowActions` and of `actionRefusal` (each answer of point 9 against each of the four actions, with a name that holds quotation marks and one that is long). Browser tests in a new `e2e/boardListActions.spec.ts`, on the three kinds of folder as the other list tests are: every action by mouse and by keyboard alone; each state of a row against the actions it offers; the menu's keys of point 2; rename kept by Enter, kept by leaving, cancelled by Escape, with an unchanged title, with only spaces, to a title another board has (the file is numbered and both show their file names, B9), and to one with characters a file name cannot hold; the foot holding one thing at a time; Deleted boards open and closed across a reload of the list and of the page; each refusal of point 9 that can be arranged (a board file held open on Windows; a folder made read-only where the test kit can; a board deleted through the API between the list's load and the click; Yuriful stopped); the disabled buttons of point 3 while an answer is held back; and the two-tab cases of point 11. The helpers in `e2e/boardPages.ts` and `e2e/vaultProcess.ts` are used and extended, not copied.

**Size.** The page gains a menu, a field, a notice and a closed section; with its tests the step will pass 1,500 lines as 3c-1 did, almost all of it tests. It is not cut again: the four actions share one menu and one foot, and a half of them would leave the foot built for nothing.

**For the owner, decisions taken while you were away,** each changing what a person sees; say which to overturn:

1. Leaving the rename field keeps the new title, as on the canvas. The other way (only Enter keeps) is safer against a stray click and differs from the canvas.
2. A board held open by another program offers Duplicate and Delete but not Rename.
3. After Delete the focus is on the notice's Restore, so that Enter undoes it; after Duplicate and Restore it is on the board's row.
4. The list's refusals say "try again" where a save says "Retry".
5. When the board acted on has gone meanwhile, the foot says "“Sleeves” is no longer in `<folder>`." and the list is loaded again.
6. Deleted boards closes again at each load of the page, and stays as left while the page is open.

## Settled while the tests of 3c-2 were written

The tests were written by Neon on `1ad12bab`: 5 unit tests of `rowActions`, 15 of the refusals' sentences, and 22 browser tests in `e2e/boardListActions.spec.ts`, run on the three kinds of folder, with helpers added to `e2e/boardPages.ts`. Neon cannot run tests; the implementer runs them and reports each one that has to change. Thirteen things were unclear to the writer. The coordinator settled them as follows; where a test was written to another reading, the implementer changes the test.

1. **The module is `src/persistence/listActions.ts`,** not `boardActions.ts`: `boardActions.rules.test.ts` and its kit already hold the server's tests of step 3b. The tests of the sentences move to `src/persistence/listActions.rules.test.ts`. Point 9 above is read with that name.
2. **A board with a missing image (changes point 9).** Rename is refused for it as a save is (`unstorable`), and the server says why; Duplicate copies it as it is saved (B35), which the first version of this point had wrong (see "Review of 3c-2"). The foot shows the answer's own words when it has them ("An image on this board is not in assets."), as a refused save does, and "That couldn’t be done." only when it has none. This is what the plan promised for 3c under "what Rename shows for a board with a missing image".
3. **Where the drawing and the points differ, the points hold:** the field is named "Board title", Deleted boards is a button with `aria-expanded`, and each of its buttons is named "Restore `<title>`".
4. **No answer is not an answer (clears up point 3):** when Yuriful cannot be reached the list is not loaded again, so the rows stay under the sentence.
5. **A board that cannot be read** is named by its file in the delete notice ("“Broken.board.jsonl” was moved to Deleted boards."), since that is what its row showed, and by the title the server gives in Deleted boards ("Broken").
6. **A held file in the bin** is named in the refusal as the server names it, with its time in front. A bin file held by another program is rare; it gets no rule of its own.
7. **`conflict`, whatever its `outside`, and `deleted`** give the "no longer in" sentence: of the folder for Rename, Duplicate and Delete, of Deleted boards for Restore.
8. **A refused rename** closes the field, shows the title as it was, and puts the focus on the row's Actions button.
9. **Escape, and Enter on an unchanged title,** close the field with the focus on the row's Actions button, where the person came from. The implementer adds that to the tests.
10. **The title sent** may be as typed or already put through `normalizeTitle`; the server settles it either way.
11. **A click on another row's Actions button** while a menu is open closes that menu and opens the other, in the one click.
12. **An answer the list does not know** (a folder changed under the page, rule 28d) is "That couldn’t be done.", and the list is loaded again.
13. **Leaving the rename field by clicking a link** (New board, another board) keeps the title and follows the link. The rename is sent so that leaving the page does not drop it (`keepalive`). Not tested beyond a click on the heading.

## Settled while 3c-2 was built

Built by Opus on `e2a87e1a`, from the 42 tests of Neon and the two sections above, and merged by the coordinator. What the build decided, each small unless marked:

1. **A switch to another window or tab leaves the rename field open (for the owner).** Leaving the field keeps the title only while the page itself has the focus. Otherwise point 3 (no reload of the list while a title is edited) could never matter, and looking a name up in another window would rename the file. The other way: switching away keeps the title, as a click elsewhere does.
2. **The hint stands under the field at every width, and the time stays in its column (for the owner).** Point 4 says "under it"; the drawing had the hint where the time is and hid it in a narrow window.
3. The menu opens upward when the page’s edge would cut it off.
4. A second click on a row’s Actions button closes its menu. Home and End jump to the first and last item. Tab closes the menu and moves on from its button.
5. When the list cannot be loaded on a return to the tab, the foot and Deleted boards go with the rows, so "Can’t reach Yuriful…" is said once.
6. When an action is answered and the load after it fails, the rows stay as they were. An answer cut off part way is no answer.
7. The title is sent already through `normalizeTitle`, and the field takes 120 characters, as the name on the canvas does.
8. The held-file and cannot-write sentences are now made in one place (`heldSentence`, `cannotWriteMessage(answer, folder, then)`), which the board’s own "Retry" and "Reload" sentences use unchanged.

**Tests changed by the build,** none weakened: the sentences’ tests moved to `listActions.rules.test.ts` (point 1 of the section above) and expect the server’s own words for `unstorable` (point 2), with one added for an answer the list does not know (point 12); focus checks added for Escape, Enter on an unchanged title and Enter on a title of only spaces (point 9); the test with a really held file failed because Node’s own handle lets Windows move the file, so it now holds the file through PowerShell as another program would (`holdFileLikeAnotherProgram` in `e2e/boardPages.ts`), its steps and expectations unchanged; nine tests added in `e2e/boardList.spec.ts` that the button, the open menu, the field and its hint, the notice and open Deleted boards stay inside a window of 320, 480 and 1,280 px.

**Breaks made on purpose by the builder,** each restored: Rename offered on a held board (2 unit, 3 browser tests fail); leaving the field cancels (3); Delete asks first (33); the list reloads on a return to the tab while a title is edited (3); a refusal leaves the old notice at the foot (3); the link missing from B32’s sentence (3); the menu anchored at the left (6 of the 9 narrow-window tests).

**By hand,** by the builder, on a temporary folder on port 5244: four boards made, one renamed by keyboard alone, one duplicated, two deleted and restored (one from the notice, one from Deleted boards), a delete refused while PowerShell held the file. Two faults seen there were fixed before the merge: the next row’s button showed through an open menu, and the time sat low beside the field. The coordinator looked at the screenshots against states 2, 3 and 5 of the drawing: they match, but for the hint (decision 2), a small triangle on "Deleted boards", and the menu opening upward.

**Checks on the merged tree,** by the coordinator: lint, typecheck and build clean; unit tests 164 files, 3,984 passed, 48 skipped; the whole browser suite on port 5251, 1,147 passed.

**Known limits recorded in the README:** closing the tab with the field open drops the typed title, and so does a refused rename; the delete notice goes at a load of the page; rows stay stale when the load after an answered action fails; a screen reader may not read the notice aloud (the focus moves to its Restore).

## Settled before the tests of 3d were written

By the coordinator, on `1ad12bab`, while the owner was away. Step 3d is the menu in the header (B16 to B18). How it looks is drawn in `docs/agent-canvas-board-menu-drawing.html`, four states. **The owner approved that drawing on 8 December 2026.** The points below are about what the menu does, which the tests hold; the look can change after the owner has seen it without touching them.

1. **The button** stands at the end of the board's name field, named "Boards", with `aria-haspopup="menu"` and `aria-expanded`. The name field is untouched (B16).
2. **When it is there (B18).** Only with a folder. Not on a tab that opened read-only because Yuriful could not be reached. It is there on every other board, a new board at `/new` and a board that is read-only for another reason included. It is disabled while a text is being edited or an image cropped, as the Frames button is.
3. **What it holds (B16).** A `role="menu"` named "Boards". First the boards, each a link with `role="menuitem"` to the board's address (`addressOf`), named as the list names it (the title, or the file name for a board that is not `ok` or has no title): the eight most recently changed, newest first, the same moment in file-name order, which is the list's own order cut at eight. The board the tab is on, when it is among them, carries `aria-current="page"`; a board changed long ago that is open now is simply not among them. A row whose title another board in the folder shares shows its file name beside it (`showsFile` over all the folder's boards, not only the eight), and a row that is not `ok` shows the list's few words ("can’t be read", "saved by a newer Yuriful", "open in another program"). Then a line, then two links with `role="menuitem"`: "New board" to `/new` and "All boards" to `/boards`. A folder with no saved board shows only those two.
4. **Loaded each time it opens (B17).** A press on the button asks for the list (`GET /api/boards`) and the menu opens when the answer is there; nothing is kept between openings. When there is no answer the menu holds one line, "Can’t reach Yuriful.", and nothing else.
5. **Keys and clicks (B17).** Enter, Space or a click on the button opens the menu with its first item focused. Down and Up move through every item, the two links at the end included, and stop at the ends. Enter on an item, or a click, follows its link: an ordinary page load (B6), so an edit still waiting is saved or the browser's leave warning is shown, as when leaving any other way. Ctrl or Cmd with a click, or a middle click, opens the board in a new tab and leaves the menu as it is. Escape closes the menu and puts the focus back on the button. A click outside, or Tab, closes it. A press on the button while it is open closes it.
6. **The row of the board you are on** is a link like the others; following it loads the page again.
7. **Nothing else changes:** the list page has no such menu, and the tab's title, the address and what the browser remembers are untouched by opening the menu.

**For the tests.** Unit tests of a pure function `menuRows(rows, openFile)` in `src/model/boardAddress.ts`, which gives at most eight `{ file, name, address, current, showFile, why }` in order: nine boards against eight shown; ties; the open board among them and not; shared titles inside and outside the eight; each state. Browser tests in a new `e2e/boardMenu.spec.ts` on the three kinds of folder: the button there or not, by each case of point 2; the menu's contents with one board, nine boards, shared titles and a file that cannot be read; a board saved in another tab between two openings appears at the second (point 4); every key and click of point 5; following a row, New board and All boards, with and without an edit waiting; Yuriful stopped; disabled while a text is edited.

**For the owner, decisions taken while you were away:** the open board is marked only when it is among the eight most recently changed, and is not added as a ninth; the menu waits for the list's answer before it opens, with no "loading" line; the button is disabled while you edit a text or crop, like Frames.

## Settled while the tests of 3d were written

The tests were written by Neon on `e2a87e1a`: 11 unit tests of `menuRows` in `src/model/boardMenu.rules.test.ts`, and 23 browser tests in `e2e/boardMenu.spec.ts`, run on the three kinds of folder, with their helpers in a new `e2e/boardMenuPages.ts`. Neon cannot run tests; the implementer runs them and reports each one that has to change. Seven things were unclear to the writer, settled here by the coordinator:

1. **A row is named by the board's name alone.** Its file name or its reason is inside the row and described to a screen reader, but is not part of the name; the mark of the open board is hidden from a screen reader, which is told by `aria-current`.
2. **A row already named by its file never shows the file a second time** (two boards with empty titles would otherwise each show it twice). The implementer adds that case to the unit tests. The list page has the same doubling for such a pair; it is left as it is.
3. **The menu that says "Can’t reach Yuriful."** has the focus itself, there being no item; Escape closes it and returns to the button as always.
4. **On a new board nothing in the menu is marked** as the page you are on, "New board" included.
5. **The line before "New board"** is not tested: how it is drawn belongs to the look.
6. **A click or Enter on an item closes the menu** as it follows the link, so a menu is not left open when the browser's leave warning is turned down. A click that opens a new tab leaves it open (point 5).
7. **The helper that hides the two other boards from a test** (`ownBoardsOnly` in `e2e/vaultProcess.ts`) throws when Yuriful is stopped. The tests work round it; the implementer may make the helper pass the refusal on and drop the workaround.

Also from the tests, for the implementer: the menu follows the board's file as it changes in place (after a new board's first save and after a rename), not only the address the page opened with; and the keys the open menu takes do not reach the canvas.

## Settled while 3d was built

Built by Opus on `b6e7a029`, from the 34 tests of Neon and the two sections above, and merged by the coordinator. It was started when both reviews of 3c-2 on Windows had found nothing above low and while the pass on a Mac was still out: the menu is in the header of an open board and touches nothing of the list page that pass was looking at (decided by the coordinator, 8 December 2026). What the build decided, all small:

1. The button is hidden on every tab that opened unable to reach Yuriful, also when the folder answered and only the board’s own load did not (B18’s words). A test holds it.
2. The button is there as soon as the folder is known, before the board has loaded, so that the name does not shift when it arrives.
3. Home and End jump to the first and last item, as in the list’s row menu; the two menus now share their keys in `src/ui/menuKeys.ts`, and the list behaves as it did.
4. A click with Shift or Alt leaves the menu open, as one with Ctrl or Cmd does: the browser opens a window or downloads.
5. Copy, cut and paste do nothing to the board while the menu has the focus, as with the Jump to… panel; the menu’s keys do not reach the canvas.
6. After a click or Enter on an item the focus is on the button. It shows only when the leave warning is turned down.
7. A second press while the list is being asked for sets the answer aside; so does starting to edit a text or crop.
8. The board the tab is on is read from the page’s address, which follows the file after a first save and a rename.
9. The menu is 300 px wide and never wider than the window less 32 px.
10. The list’s words for a board that cannot be opened, its order and its naming moved to `src/model/boardAddress.ts` (`WHY`, `byChange`, `rowName`) for both to use.

**Following an item with work not yet saved** is what following any link on the page already was: a name half typed is taken in, the closing save of rule 36 is sent as the page goes, and with a save held up the browser asks before leaving. The builder ran both ways: an edit made just before switching reached the folder; with a save held up, turning the warning down kept the board, and accepting it left with the edit saved.

**Tests changed by the build,** none weakened: in the held-save test the second note was placed inside the first note’s box and is moved, and "close the menu if it is still open" became "the menu is closed" (point 6 of the section above). Added: one unit test that a board named by its file never shows the file twice; browser tests that there is no button when only the board’s own load failed, that the open menu’s keys leave a selected note where it is, that the file name or the reason is an item’s description and not in its name, and that the "Can’t reach Yuriful." menu has the focus. That makes 12 unit tests and 25 browser tests. The builder did not run the tests before building; the breaks below show that they notice.

**Breaks made on purpose by the builder,** each restored: the button shown without a folder (the plain development server test fails); the open board not marked (5 unit, 11 browser tests); nine boards shown (4 unit, 2 browser); the button enabled while a text is edited (1); the menu opened empty before the answer (3); an item’s name holding its file or reason (3); the menu’s keys reaching the canvas, the button shown when the board’s own load failed, the unreachable menu not focused, no description on the rows, the file shown twice (the test added for each).

**By hand,** by the builder, on a temporary folder of ten boards on port 5244, at 1,280 and 480 px, by mouse and by keyboard alone. The coordinator looked at the screenshots against the drawing’s four states: they match. At 480 px the name field and the button end before the save area begins; the page under the header keeps its width of at least 720 px as before, so the save status is off to the right there.

**Checks on the merged tree,** by the coordinator: lint, typecheck and build clean; unit tests 165 files, 3,996 passed, 48 skipped; the whole browser suite on port 5251, 1,222 passed.

**Known limits recorded in the README:** a board renamed in another tab is not marked in this tab’s menu until the tab is reloaded; a window shorter than about 380 px cuts the menu’s foot off.

## Settled while 3c-1 was built

Built by Opus from the tests of its rules (52, by Neon; none had to change), on `b4fff795`; brought onto the commits since with a three-way merge that needed nothing settled by hand. Checked by the coordinator on the merged tree: lint, typecheck, build, the unit tests (159 files, 3,856 passed, 48 skipped) and the whole browser suite (1,027 passed).

**How it is built.** The address rules are pure functions in `src/model/boardAddress.ts`, with `routeOf(place, rows, lastId, tab)` deciding what the page does. `chooseStore` asks the list, routes, and gives the page a board's store, or the list with its rows. `src/persistence/boardMemory.ts` is what the browser remembers. The store tells the page its board's id and file whenever either is known or changes (`onBoard`), which is what changes the address in place and keeps the memory. A store whose file has gone looks for its board by id at load. The list is `src/ui/BoardList.tsx`; the header selects the name of a new board. The server gives the page at every address of B1.

**The step is larger than the 1,500 lines a step is held to:** 2,374 lines added and 74 removed, of which the tests written beforehand are about 1,850 and the app about 600. The limit is there so that a review can finish in one round; the app's part is well inside it, so the coordinator took it as it is.

**Decisions the implementer made.**

1. **For the owner (medium): the name is selected only on a page opened at `/new`.** `/` in an empty folder lands on `/new`, as B2 says, but with the name not selected, as before this step. With it selected there too, the first key pressed in a fresh folder (T for the text tool, say) would be typed into the name. B4 read alone says the name is selected at `/new` however it was reached. Put to the owner, who chose on 8 December 2026 to have the name selected there too: B4 as written. That change is made after this step, as its own commit, before the step is reviewed.
2. An address whose name does not decode (`/b/%E0%A4%A`) gets the app's page and goes to the list; before, the development server answered it with an error page.
3. An address whose name holds an encoded slash (`/b/a%2Fb`) shows the sentence of B5.
4. When the list is loaded again on coming back to the tab and Yuriful does not answer, the rows are replaced by the sentence of B15.
5. A board with an empty title is listed under its file name.
6. If another tab copies the browser's board into an empty folder first, a tab sitting on `/new` there opens that board at its next load and its address becomes that board's.
7. "No boards yet." sits under the heading and the button, as drawn (B13 corrected above).

**Tests changed, with the reason.** The two new browser spec files were added to the list run on folders that also hold two other boards. The contract test narrowed in 3b ("a board changed since this tab loaded / load") is restored: its second save changes the title again, and the store finds the board by id. `e2e/vaultProcess.ts` gained `boardAddress(vault)`, the test's own board's address, or `/` for a folder with no board (not `/new`, because of decision 1); the folder specs open their board through it. One line in `server/otherVault.test.ts` for the new kind of result.

**Breaks made on purpose (implementer), each restored,** counted in the unit tests and the two new browser specs: `/` ignoring the board last opened fails 2 and 4; an address matching a file whatever its capitals fails 0 and 1; the reload no longer following a renamed board fails 0 and 1; the address staying put after a save that renames the file fails 0 and 4. The second and third are each held by one browser test and no unit test, because `routeOf` has no unit tests of its own.

**By hand (implementer),** on a new folder: `/` went to `/new`; the first note saved and the address became `/b/Untitled%20board`; retitled "Moodboard" it became `/b/Moodboard`; New board selected the name, and "Sleeves" with a note gave `/b/Sleeves`; the list showed both, the later first; each opened from the list and stayed on reload; retitled "Album: rev 2?" the address became `/b/Album%20rev%202`; `/b/Sleves` showed the list with the sentence of B5 and kept the address; `/` opened the board last opened, and in a new browser the list.

**What a person could meet that the rules do not cover,** recorded as known limits in the README: a second tab or a bookmark at a renamed board's old address gets the sentence of B5; with two files of one board id, a following reload takes the first listed; the list's "today" is worked out at load.

### The owner's answer (8 December 2026): the name is selected in an empty folder too

Asked whether a new board's name should be selected when Yuriful is opened at `/` on a folder with no board, the owner answered "Go for B": select it there too. The rules, for the tests:

S1. Whenever the page opens a new board in a folder, its name is selected and ready to type: at `/new`, from **New board** on the list, and at `/` in a folder with no board, which lands on `/new` (B2). This is B4 as written.

S2. A board that the first copy brings from the browser (rules 30 to 33a) is not a new board: it opens with its own title, saved, and nothing is selected. While **Copy it here too** is offered, the board on the page is a new one and S1 applies to it.

S3. A reload of a page on `/new` before anything was written is again a new board, and its name is selected again.

S4. Nothing changes in browser storage, on a board opened at its address, or on a board that cannot be edited.

S5. What typing, Enter, Escape and a click on the canvas do in the selected name is what they do at `/new` today. Nothing is written until the first edit, and a changed name is an edit as it is today.

**What it costs the person,** said to the owner before they chose: in a fresh folder the first key pressed goes into the name, so the `T` key types a "t" there and does not pick the text tool until the name is left.

**What it changes in the tests:** `boardAddress(vault)` in `e2e/vaultProcess.ts` gives `/` for a folder with no board, and the older folder tests that start on an empty folder press keys on the canvas straight away; they leave the name first, in one shared place. Made as its own commit after `5c1e8265` and reviewed with step 3c-1.

**Built by Opus on `46befe05`,** tests first. The change to the app is one line in `src/persistence/chooseStore.ts`: a board counts as new when the page lands on a new board, not only when the address typed was `/new`. The header's own check (still new, and can be edited) is what keeps S2 and S4. Checked by the coordinator on the merged tree: lint, typecheck, build, the unit tests (160 files, 3,942 passed, 48 skipped) and the whole browser suite (1,057 passed).

- **Tests of the rules:** 16 unit tests in `src/persistence/chooseStore.newName.rules.test.ts` (4 failed before the change: `/` on an empty folder three ways, and the reload of `/new`) and 10 browser tests at the end of `e2e/boardAddresses.spec.ts`, each run on the three kinds of folder (5 failed before the change in each; the other 5 are guards for S2 and S4 that held already).
- **Older tests:** `e2e/vaultProcess.ts` gained `openBoardAddress(page, vault)` and `leaveNewBoardName(page)`. The folder specs open their board through the first, which presses Escape in the name only when the folder had no board and the page says "Not saved yet". `copyOffer` row 5 and `vaultFolders` leave the name the same way. No assertion was removed or loosened.
- **Decisions the implementer made,** all small: Escape, not a click, is how the older tests leave the name, because a click also acts on the canvas; the tests expect "t", since the key without Shift types a lowercase letter.
- **Breaks made on purpose, each restored:** the name not selected at `/` on an empty folder fails 4 unit tests and 51 browser tests; the name selected on a board the first copy brought (the header's check removed) fails 4 browser tests; a board at its address answered as new fails 6 unit tests and no browser test, because the header's check hides it on the page.
- **By hand (implementer):** on an empty folder `/` moved to `/new` with "Untitled board" selected; "Zine covers" and Enter gave `/b/Zine%20covers` and "Saved to" the folder, and a note was saved into `boards/Zine covers.board.jsonl`. On a second empty folder the T key made the name "t" and wrote nothing; Escape put "Untitled board" back, and T with a click then opened a text box.
- **What a person can meet,** in the README's known limits: while the name is selected every shortcut is typed into it, also after a click on a toolbar button, which does not take the focus. `/new` behaved this way already; it is now also the first thing met in a fresh folder.

## Review of 3c-1

**By use, Sol (gpt-6.2-sol), on `e9656ac0`** (step 3c-1 with the name selected in an empty folder), in its own copy, in Chromium on Windows with real keys and clicks. What held: four fresh folders (`/` lands on `/new` with the name selected; a name and Enter saves under it; Escape and a click on the canvas keep "Untitled board"; the T key types "t" and writes nothing; a reload of an unsaved `/new` selects again; the first copy opens unselected); ten boards made through New board with punctuation, other scripts, a trailing space and dot, 120 characters and a name twice, each checked for address, tab title, file name, row, order and time; keyboard use of the list, middle-click and Ctrl+click, Back and Forward; a retitle changing the address at the save; a tab left behind refusing to overwrite a renamed board and following it on Reload; two boards in two tabs; the last board kept across a restart of the browser, and the list in a new profile; a file renamed by hand followed on reload, a file removed by hand refusing the next save; wrong capitals, `.board.jsonl` on the end, `/new/`, a query or a fragment; a cut file, a newer format and a held file each listed with its reason and opened read-only; the plain dev server; Yuriful stopped and started again.

| Finding | Priority | Why | What was done |
|---|---|---|---|
| In a window narrower than 720 px the list is laid out 720 px wide: New board and every time are beyond the right edge | Medium | Half of a laptop screen is 683 px | Fixed: the list page shared the canvas page's minimum width, and no longer does (N1 to N3 below) |
| With Margins in one tab and Record jackets opened later in another, retitling Margins makes `/` open it | Medium | Two tabs and a retitle are ordinary, and point 4 says a later save writes the tab's memory only. It could have been low: a person may not notice which board `/` opens | Fixed: the store told the page "my board" the same way for a load and for a rename, and now says which moment it is (M1 to M3 below) |
| "There is no board named …" stays above the list after the list has loaded again and now holds a board of that name | Low | It takes a board of exactly that name made in another tab while the wrong address is open | Dismissed; in the README's known limits |
| The README said every board that cannot be opened for editing is listed with a reason; a board with a missing image is listed like any other | Low | The list is as B10 says; the sentence was too wide | Sentence corrected |
| "A second tab" in the README's known limits: a tab that already had the board open does follow a rename | Low | Wording | Sentence corrected |

**The rules of the fix,** given to the implementer (Opus, on `e9656ac0`, tests first):

N1. At every window width from 320 px up, the heading, New board, each row's title and each row's time are inside the window, and the list page does not scroll sideways.

N2. A long title wraps inside its row; the time stays on one line and is never pushed out.

N3. Nothing changes at 720 px and more, and nothing on the canvas page, which keeps its minimum width.

M1. The last board (B3) is written when a board has loaded and when a new board's first save is answered. Never by a later save, whatever it renames.

M2. The tab's own board is written at those moments and whenever a save's answer carries another file name.

M3. Everything else stays: the address changes in place on a rename, a reload follows the renamed board, a browser that refuses a store works without it.

**How it was fixed.** `BoardList` gives its page a second class and `src/styles.css` takes the 720 px minimum off it; the canvas page is untouched (still 720 px wide in a 480 px window, by hand). `HttpBoardStore` tells the page its board with the moment, `opened` or `renamed`; a save sent with no base is a new board's first, which the store knew already, so nothing new is remembered. `chooseStore` writes both memories for `opened` and the tab's alone for `renamed`. About 44 lines of the app.

- **Tests:** `src/persistence/boardMemory.rules.test.ts` (new; the real store on a real folder through `chooseStore` and the browser's memory: a load, a first save, a save that renames a loaded board and a new one, a save that does not rename, both stores refusing, the keys; the two renaming tests failed before the fix); in `e2e/boardList.spec.ts` the boxes and the scroll width at 320, 480, 683 and 1280 px with a short title, a 120-character title and two boards of one title (failed before at 320, 480 and 683); in `e2e/boardAddresses.spec.ts` the reviewer's steps, then a reload of the renamed tab (failed before). No older assertion changed.
- **Breaks made on purpose, each restored:** the narrow fix undone fails 9 browser tests; a renaming save writing the last board fails 6 unit and 3 browser tests; a first save not writing it fails 6 unit and 3 browser tests.
- **By hand (implementer):** screenshots of the list at 320, 480, 683 and 1280 px, the coordinator looked at 320 and 480: New board and the times in view, the long title wrapped. The reviewer's steps: `/` in a new tab went to Record jackets.
- **Decision the implementer made,** small: a reload of the renamed tab is a load, so that board is then the last opened (M1 as written).
- **Left alone:** no browser test holds the canvas page's 720 px minimum; a file name made from a long title is cut at a word, which is how names were made before this step.
- **Checked by the coordinator on the merged tree:** lint, typecheck, build, the unit tests (163 files, 3,963 passed, 48 skipped) and the whole browser suite (1,072 passed).

**Re-review of the fix, Sol (gpt-6.2-sol), on `292a76a6`,** by hand in its own copy. What held: at ten widths from 320 to 1920 px, and at 200% zoom, rows kept their times on one line and wrapped long titles, Japanese ones too, with file names, reasons, keyboard focus and Enter working; the canvas page measured the same as on the parent commit at 480 and 1280 px, and the list the same at 720 px and more; a retitle left `/` on the board opened later; first saves, late answers, numbered file names, later saves, a refused save and Reload, and reloads that follow a rename again and again; with both stores made to throw, opening, saving and retitling still worked.

| Finding | Priority | Why | What was done |
|---|---|---|---|
| At 320 px the sentence "There is no board named …" runs past the right edge when the name is long and has no spaces, and the page scrolls sideways | Low | It takes a wrong or outdated address with a long unbroken name in a narrow window; the list under it stays usable. It was so before the fix | Dismissed; in the README's known limits |
| The README said a tab that had a board open follows it after a rename, without saying: unless another board has taken the old name, which the reload then opens | Low | The address rule as settled (point 5); both boards stay whole | Clause added to the README |
| The README said a title change does not make a board the one `/` opens; a new board named as its first edit is opened by `/` once that save is answered | Low | M1 as written; the sentence was too wide | Sentence corrected |

**Nothing above low: the fix is settled.** The two README sentences were checked by the coordinator against what the reviewer saw; they get no round of their own. The narrow list drew one medium finding and then one low one; it is not an area flagged twice. The adversarial reading of 3c-1 is under way.

**Adversarial reading, Sol (gpt-6.2-sol), on `292a76a6`,** in its own copy, each finding shown with a script in Chromium unless said otherwise. It found no loss of saved work that cannot be got back. What held: the refusals of the store before the step are all still there (old and new compared); a save sent after a file name was taken by another board is refused; `/new` beside a board of the same title makes a numbered file and leaves the other board's bytes alone; going to another address with an edit waiting raises the leave warning and saves; `/boards` and a wrong address in an empty folder copy nothing from the browser, `/new` copies as the rules say, and two tabs taking the copy offer open the one file; two ports, and two folders one after the other on one port, keep their own memories; the page rewrite runs after the `/api/` routes and board requests still pass the plain-file-name guard.

| Finding | Priority | Why | What was done |
|---|---|---|---|
| Back to a board the browser kept as it was (no load) leaves both memories on the board come back from: `/` in a new tab opens that one, and if the board now showing is renamed in another tab before this tab edits or reloads, a reload shows "There is no board named …" | Low; the reviewer called it medium, and it is near the line | Point 4 writes the memories when a board has loaded, and coming back is not a load, so `/` does what the rule says: it opens the board opened last. The part that breaks a rule (the reload not following, point 5) needs Back, then a rename in another tab, then a reload, before any edit here. Nothing is lost; the board is in the list | Dismissed; in the README's known limits. **For the owner:** writing the memories again when the browser brings a page back would make `/` follow Back too. It adds one more moment at which the memory is written and one review round. This is the second finding about what the browser remembers (the first was the retitle, fixed); a third would go to the owner as "simplify or cut" |
| A tab starting on `/new` in an empty folder, between its two reads of the list, takes up a board another tab saves in that instant, and its edits go to that board | Low | Two tabs starting within milliseconds on an empty folder. The other title is in the history, and `/new` again makes a board of its own. It comes from choosing an empty folder's board at each load so that another tab's first copy is found (rule O7) | Dismissed |
| A reload that follows a renamed board opens another board when the file it was told is replaced by a different board between the list and the load | Low | A file swapped by a sync tool inside one request's time. Both boards stay whole and listed | Dismissed |
| Of two list loads under way at once, the older answer arriving last puts the older list on screen | Low | Answers out of order from a server on the same computer; the next return to the tab puts it right | Dismissed |
| A list whose first load failed does not load again on coming back to the tab | Low | Yuriful has to stop between the page and its list. The page says "Reload to try again", and a reload does | Dismissed |
| The sentence of B5 wider than a narrow window for a long unbroken name | Low | Already recorded in the re-review | Dismissed |
| Read, not shown: on a file system that changes the spelling of accented letters when it makes a file, a new tab at the address the save gave could get B5 | Low, unverified | The Macs' file system keeps the spelling it is given; an older disk format would not | To be tried in the pass on a Mac after 3c-2: `/b/Überblick` in a new tab |
| Read, not shown: on a Mac or Linux a file renamed by hand to a name with a backslash is listed but cannot be opened | Low | A name made by hand | Dismissed |

**Test gaps it named, all for the findings above or for breaks no person would be the first to meet;** none is filled: both memories after a Back from the browser's cache; a board arriving between the two reads at start; a followed file changing owner; two list loads answered out of order, a later load failing, and coming back after a first failure; the leave warning on a change of address with an edit waiting (shown by script, held by the older leave tests, not by the address tests); Escape in a new board's name after typing (the tests press it with the name untouched; the implementer tried it by hand); "No boards yet." standing above the button; two folders on one port.

**Nothing above low: step 3c-1 is done.** Where the coordinator differed from the reviewer: the first finding, taken as low for the reason given. Reviewers: Sol three times (by use on `e9656ac0`, the fix on `292a76a6` by hand, and this reading). 3c-2 can start.

## Review of 3c-2

### First review, by using it

Sol on xhigh, on `cc10c3b4`, in its own copy, in Chromium on Windows at 1,280, 480 and 320 px: five boards with real titles, every action by mouse and by keyboard, two tabs, held files, a file that cannot be read, one from a newer Yuriful, a file moved away after the list loaded, Yuriful stopped and started again. The priorities are the coordinator’s.

| Finding | Priority | Why | What was done |
| --- | --- | --- | --- |
| A board with a title of 116 to 120 characters is duplicated; Enter in the copy’s rename field, nothing typed, cuts the title to 120 and so takes " copy" off | Low | Needs a title at the limit of what a title holds; both boards and what is on them stay, and a shorter title tells them apart. The cause is on the server, which gives a copy a title longer than the limit | Dismissed; known limit. The alternative: the server shortens the title so that " copy" fits, a change to step 3b’s code and one review round |
| Duplicate copies a board that names a missing image, where point 2 of "Settled while the tests of 3c-2 were written" said it is refused | Low | Needs an image file taken out of `assets/` by hand or by a sync that stopped half way; the copy is read-only for the same reason the original is, and both open once the image is back. Point 2 described the server wrongly: B35 copies the board as it is saved, and the server does. Point 2 is corrected | Dismissed; known limit |
| In the menu, the item under the pointer and the item with the keyboard’s focus look the same | Low | Needs the menu opened by mouse and then worked by keys with the pointer left on another item; a wrong Delete is undone by the Restore that has the focus. Taken as low and not medium because the two ways of working are seldom mixed in one menu | Dismissed; known limit. The alternative: the pointer moves the focus, so one item is ever marked; one review round |
| With Windows’ forced colours the menu shows no focus | Low | An unusual display setting | Dismissed; known limit |
| After a rename refused for a held file, the row has no Rename until the list is loaded again | Low | Needs another program holding the board file at that moment; coming back to the tab loads the list | Dismissed; known limit |
| README: a restored board "with a number after its name"; "the other buttons are off" | Wording | The number goes in the file’s name and the title stays; Deleted boards can still be opened while an action waits | Corrected in the README, checked against the code by the coordinator |

What held: every flow of the brief, the menu’s keys, the three widths with the last row’s menu in a short window, the two-tab cases of point 11, the refusals that could be arranged, and recovery after Yuriful was stopped. Not tried: the 30 days, and what a screen reader says.

**Nothing above low.** Where the coordinator differed from the reviewer: the first finding, which the reviewer held to be met in ordinary use.

### Second review, of things happening together

Sol on xhigh, on `cc10c3b4`, reading the code, with a browser probe on a temporary folder for the two findings. The priorities are the coordinator’s.

| Finding | Priority | Why | What was done |
| --- | --- | --- | --- |
| The list stays on screen in one window. In another window "Shelf" is renamed "Moved Shelf" and another board is then renamed "Shelf". Delete on the first window’s old "Shelf" row moves the second board to Deleted boards, because the request names the file and not the board | Low | Needs two windows side by side (a tab loads the list again when it is come back to), a name given to another board in between, and an action on the row that is out of date. Nothing is lost: the notice names the board that went and its Restore brings it back, and the bin keeps it 30 days. Near the line, since the wrong board is acted on; taken as low because the sequence is rare and seen at once | Dismissed; known limit. The alternative, for the owner: each action carries the board’s id and the server refuses it when the file now holds another board ("“Shelf” is no longer in …"). That changes the four routes of step 3b and costs a review round |
| A load of the list is on its way when Rename is opened on a row that the load then removes (the board was renamed in another window): the field goes with what was typed, and the list no longer loads itself again until the page is reloaded | Low | Needs the field opened in the milliseconds a load takes, on a row another window has just renamed | Dismissed; known limit |
| An answer of `cannot-write` with a reason the page does not know could leave the buttons off | Low | The server gives no such answer | Dismissed |

What held, run: a rename kept by following another board’s link (also one that differs only in case), and the notice’s Restore bringing back the exact entry. Read: Enter then blur and Escape then blur keep or cancel once; an action sets aside a load that was on its way; focus follows the file the answer names, so two boards of one title stay apart; a later delete replaces the notice and a restore clears it; a tab’s saves carry the board’s id and what they expect, so a rename from the list makes an older edit a conflict and a delete makes the read-only state of B32, with the edit still in the tab; the header’s own sentences are unchanged.

**Nothing above low in either review: step 3c-2 is done on Windows.** Where the coordinator differed from the reviewers: the copy of a board with a title at the limit (first review) and the out-of-date row (second review), both held by the reviewer to be met now and then. Reviewers: Sol twice on `cc10c3b4`. Checks on that commit, by the coordinator: lint, typecheck and build clean; unit tests 164 files, 3,984 passed, 48 skipped; the whole browser suite, 1,147 passed. What remains of the review of step 3c is the one pass on a Mac.

### The pass on a Mac, for step 3c

**Reviewer:** Sol (GPT-6.2, xhigh) on `seoyeon` (macOS 27.2.1, Apple M3, Node 22.23.5, npm 10.9.9, Chromium 159, APFS that does not tell capitals apart), in a scratch clone of `b6e7a029`, on ports 5180 to 5189, with a new browser profile. It covered 3c-1 and 3c-2.

**What held.** Six boards, among them "Café références", one titled in Japanese, "Album: rev 2?", "Überblick" and two that share a title, each opened by its address in a new tab, by its row and in a fresh browser, at 1,280 and 480 px. `/`, `/new` and Back and Forward as the README says; on a new board the first key goes into the name, Command+A selects it, Escape or a click on the canvas leaves the board unsaved. Rename, Duplicate, Delete and both ways to Restore by mouse and by keyboard; Tab reaches the button, the arrows, Home and End move in the menu; the list fits 480 and 320 px. The two-tab rename and delete, a restore, files renamed by hand (also in capitals only), a file made read-only, a file another program has open (renamed all the same: rule 17 is about Windows), a folder taken away and put back, Yuriful stopped and started. `/b/sleeves` beside a board "Sleeves" is B5, as on Windows, and renaming "Sleeves" to "sleeves" changes the file and the address without a number.

**Not tried:** the Mac was at its login window, so keys were sent to Chromium and not pressed: the Fn key with the arrows for Home and End, and Command+Tab with the rename field open. A full disk was given as a made-up answer.

**Checks there, each run once:** lint and typecheck passed. Unit tests: 3,955 passed, 2 failed, 75 skipped; the two are the over-size request of the earlier Mac passes (a known limit). `boardList`, `boardListActions` and `boardAddresses`: 201 passed, 3 skipped (the test with a really held file, which is for Windows).

| Finding | Priority | Why | What was done |
| --- | --- | --- | --- |
| With `boards` made read-only (`chmod 555`), Delete and Restore say "… is open in another program. Close it there, then try again." where Rename and Duplicate say Yuriful isn’t allowed to write: the server answers a refused move as a held file | Low | Needs the folder’s permissions changed while it is in use. Nothing is moved, and both work once the folder can be written; the sentence points at the wrong cure | Dismissed; known limit. The alternative: the server tells a move refused for want of permission from a held file, a change to step 3b’s code and one review round |
| `/b/Überblick` typed with the accent as a separate character shows B5; the disk opens either spelling, but the list holds the name as written | Low | An address bar gives the one-character spelling, and the list’s links are always right; it takes a name pasted from somewhere that spells it the other way. This settles the question left open in "Review of 3c-1" | Dismissed; known limit |

**Nothing above low: step 3c is done.** Reviewers of 3c-2: Sol three times (by use and by reading on `cc10c3b4`, on the Mac on `b6e7a029`).

## Review of 3d

### First review, by using it

Sol on xhigh, on `df1d2941`, in its own copy, in Chromium on Windows at 1,280, 800 and 480 px, in folders of about ten boards. The priorities are the coordinator’s. No second review by reading was ordered: the menu writes nothing (decided by the coordinator).

| Finding | Priority | Why | What was done |
| --- | --- | --- | --- |
| Rename the board in the name field and click Boards at once: the menu’s answer is from before the rename is saved, so the marked row has the old name, and once the save lands its link is the old address, which no longer has a board | Medium | Renaming a board and then reaching for the menu is ordinary, and the row under the ✓ is visibly not the board in the header. Nothing is lost | Fixed, tests first: while the menu is open, the marked row shows the tab’s own name and links to the tab’s own address (rules F1 to F4 below; "The fix, and its re-review") |
| By keyboard, open Appearance, go back to Boards with Shift+Tab and open it too: Escape closes Appearance and leaves Boards showing with the focus outside it, and Delete then removes the selected note | Low | Needs two panels opened one after the other by keyboard without closing the first; a click on any of them closes the others. Undo brings the note back. Keys reaching the board from a header button is how the header already was | Dismissed; known limit. The alternative: the Boards menu closes when the focus leaves it; one review round |
| The item under the pointer and the item with the keyboard’s focus look the same; forced colours show no focus | Low | As in the list’s row menu ("Review of 3c-2"). The second review in a row to say it, both times low, in two menus that share their keys: an early sign, told to the owner | Dismissed; known limit. The alternative, for both menus at once: the pointer moves the focus, so one item is ever marked, and the focused item gets an outline that forced colours keep; one review round |
| Two boards that share a title of some 90 characters: the title and the file name are both cut short and the two rows look the same | Low | Needs two boards with the same long title; All boards tells them apart, and the full file name is the row’s description for a screen reader | Dismissed; known limit |
| The list’s answer held back, and Tab pressed before it comes: the menu opens and takes the focus back | Low | The answer comes from this computer in milliseconds | Dismissed |
| Ctrl+A with the menu open selects the words on the page | Low | Needs a board shortcut pressed while the menu is open; nothing changes and a click clears it | Dismissed; known limit |

What held: the eight boards and the two links, the mark through switches, a first save, Back and Forward; every key with Boards alone open; Ctrl-click and the middle button; a note, a title half typed and a dropped image against an immediate switch, with the browser’s warning both ways; the button off while a text is edited or an image cropped; the menu showing boards made, renamed and deleted in another tab; read-only boards; Yuriful stopped and started; no button without a folder or on a tab whose board could not be loaded; the list’s row menu and its actions as before.

About the look, for the owner with the drawing: the menu matches it, and at 1,280 px the arrow stands far from a short name such as "Sleeves", at the end of the name field, which makes it less plain what it is for before the first click. At 800 px in a folder named "Sleeve Studio" the save status wrapped onto four lines; this commit did not make that worse (see "The fix, and its re-review").

**The fix’s rules.** F1. While the menu is open, the row marked as the open board when the answer came is the tab’s own board: it shows the name the header’s field has now and links to the tab’s own address as it is now, and stays marked when that address changes under it. F2. Every other row is as the answer gave it; nothing is asked for again while the menu is open. F3. When the tab’s board was not among the eight, no row is marked. F4. Nothing else about the menu changes.

### The fix, and its re-review

Fixed by Opus on `df1d2941`, tests first, and merged by the coordinator on top of step 4e of Slice 4. `withOpenBoard(rows, title, pathname)` in `src/model/boardAddress.ts` gives the open menu’s rows as the tab has them now; `menuRows` is unchanged. The address is now changed in place in one place, `src/ui/pageAddress.ts`, which tells the menu. What the fix decided beyond F1 to F4, all small: a marked row that the folder gave a reason (a board that cannot be read, or from a newer Yuriful) keeps the folder’s name, because that board is read-only and its name field holds a stand-in; an empty name field names the row by its file, as the list names a board without a title; a marked row that showed its file name shows the file the address has now; rows are kept by their place, so the row with the focus is not made anew when its file changes.

**Tests:** a browser test of the rename with the save held back, which failed on `df1d2941` ("Expected: "Sleeve edits" / Received: "Sleeves"") and, with the address read once and never again, at the link; a browser test of a new board before, during and after its first save (no row marked; it passes before the fix too and holds F3); eight unit tests of `withOpenBoard`. The first version of the fix put "Untitled board" in place of an unreadable board’s file name; the existing test of unreadable and newer boards caught it.

**The header at 800 px:** this step did not make it worse. On `73a85d1f` and on `df1d2941` alike, in a folder named "Sleeve Studio", the save status wraps onto four lines and stands 67 px tall in a header of 52, and "Frame tour" and "Canvas options" wrap onto two. It was so before the menu; told to the owner as something to look at with the header, not taken into this step.

**Checks on the merged tree,** by the coordinator: lint, typecheck and build clean; unit tests 171 files, 4,057 passed, 48 skipped; the whole browser suite on port 5251, 1,278 passed and 1 failed: `e2e/vaultCannotWrite.spec.ts` (the image dropped into an unwritable `assets/`), in one of its three kinds of folder, with a connection reset inside the test kit’s own request for the list, while a reviewer was driving browsers on the same computer. That spec, run alone three times over, passed 60 of 60. Taken as load; the test and the app are unchanged.

**Re-review of the fix:** Sol on xhigh, on `a77a399d`, in its own copy, narrow: the rules F1 to F4 by hand in fourteen sequences, what stands next to the fix, and the sentences changed.

| Finding | Priority | Why | What was done |
| --- | --- | --- | --- |
| The folder reads its list before a rename is saved and the answer arrives only after the save has landed: no row is marked, and the old row’s link has no board behind it. In the other order the row is right and the ✓ is missing until the menu is opened again | Low | The list is answered in milliseconds and a save waits half a second before it is sent; the answers were held back to cross them. Opening the menu again puts it right | Dismissed |
| README: "always has the name the header shows" is not so for a board that can’t be read, which keeps its file’s name as the fix decided; and a rename to a title another board has shows both rows without file names until the menu is opened again | Wording | The first is a sentence that said too much; the second follows F2 and is rare | The sentence is corrected and the second is a known limit, both checked against the code by the coordinator |

What held: the finding itself, by click, Enter and Ctrl-click, with the keyboard’s focus staying on the row as its link changed; two renames in a row, the second begun before the first was saved; a title of only spaces; `/new` before, during and after its first save; the ninth board; a rename and a delete in another tab; Back and Forward after a rename and a first save; a search hit opened, its `#…` gone, and a rename straight after; the list’s `?q=` address untouched.

**Nothing above low: step 3d is done, and with it every step of this slice.** Reviewers of 3d: Sol twice (by use on `df1d2941`, the re-review on `a77a399d`). No pass on a Mac was planned for 3d.

## Slices

Each step is one commit under about 1,500 lines, with the tests of its rules written first (Neon) and the implementation built from them (Opus), each in its own checkout; the coordinator merges and runs the full checks on the merged commit. A step starts when the review of the one before is settled.

- **3-0: record today's single board.** *Done.* Before anything is replaced, every test of the Slice 2 rules that starts Yuriful on a folder is run twice: on a folder that holds the one board, and on a folder that also holds two other boards. Today the second passes when the other two come later in name order (rule 22g: other board files are left alone), and it shows they are never touched. That is the recording. Step 3a then has to keep both passing with the other boards placed before and after in name order.
- **3a: the server holds many boards** (B1's files, B8 to B10 as data, B37 to B40; the routes for list, load, save and images; history by board id, B24 and B25). *Done.*
- **3b: rename, delete, restore, duplicate on the server** (B19 to B36 as data, the bin and its 30 days; saves that say which board they are for). *Done.*
- **3c: addresses and the list page**, in two commits, 3c-1 and 3c-2 (see "Settled before the tests of 3c were written"). *3c-1 is done, with the owner's answer about a new board's name: reviewed three times, nothing above low left ("Review of 3c-1"). 3c-2: see "Settled before the tests of 3c-2 were written"; the tests of its rules are written (42, by Neon) and it is built (see "Settled while 3c-2 was built"); both reviews found nothing above low (see "Review of 3c-2"). The pass on a Mac found nothing above low either: step 3c is done.* (B1 to B15, B23, B27 to B36 on screen, B32). User-facing strings go through the `clean-copy` skill and the page through `frontend-design`. Also the reload that follows a renamed board by its id ("For step 3c" under "Settled before the tests of 3b were written"), with the contract test narrowed in 3b restored, and what Rename shows for a board with a missing image.
- **3d: the menu in the header** (B16 to B18). *Drawn in `docs/agent-canvas-board-menu-drawing.html`, which the owner approved on 8 December 2026; see "Settled before the tests of 3d were written". The tests of its rules are written (34, by Neon) and it is built (see "Settled while 3d was built"); the review by use found one thing to fix, which is fixed, and the re-review found nothing above low (see "Review of 3d"). 3d is done.*

**Review:** Sol on xhigh, in its own copy, after each commit: first by using it as a person would (make five boards, rename them, open two in two tabs, delete and restore, do it again on a Mac with the folder shared), then adversarially for 3a and 3b, which touch saving, and for 3c-1, which changes how a tab's store finds its board. The pass on a Mac for step 3c is made once, after 3c-2, when the list has its actions (decided by the coordinator on 8 December 2026: the same ground would otherwise be walked twice). Findings are triaged with the `review-triage` skill.

**Checks:** the full gate on each merged commit: `npm run lint && npm run typecheck && npm test && npm run build`, then `npm run test:e2e`.

**Done when** a review reports no fault a person would meet in ordinary use, and nothing that loses work, crashes or leaves a board unsavable.

## Not in this slice

- Pictures of boards in the list (Slice 6).
- Search (Slice 4, step 4e, puts a search field on this list).
- Folders of boards, tags, pinning, or sorting the list another way.
- Emptying the bin by hand, or deleting for good at once. A file can still be removed from the bin folder by hand.
- A list that updates while it sits open (the held connection of Slice 6).
- Moving or copying items between boards.

## Choices made in this plan, for the owner to overturn

Each is the plain reading of an answer already given, or follows from one. They are listed so that none is a surprise.

1. **A board's address carries its name, not its id** (B1). It reads well and matches the file. The cost is that a bookmark made before a rename lands on the list (B5). An address by id would never break and would be a line of letters.
2. **Switching boards reloads the page** (B6). It reuses every protection a tab already has when it is left, and adds no way for one board's state to leak into the next. The cost is a moment of loading on each switch.
3. **The name field stays a name field; the menu gets its own button** (B16). Clicking the name today starts renaming, and that is kept.
4. **A file renamed by hand is renamed back at the next edit** (B26). It follows from "the file follows the title". The other reading (only a change of title renames) would leave a failed rename stuck (B21).
5. **The bin is this computer's own** (B33). A deleted board cannot be restored from another computer. A bin that travels with the folder would let a sync tool resurrect or double deleted boards.
6. **No confirmation before Delete** (B27), since Restore is one click away for 30 days.
7. **A duplicate keeps the ids of its items** (B35), so that links from a text to a frame still work inside the copy.
8. **No pictures in the list yet** (B8).

## The owner's answers (6 December 2026)

- **3-1, where the list lives:** both a list page and a menu in the header. A setting to choose one or the other was raised and set aside: both together "makes more sense than just having one or the other".
- **3-2, the plain address:** the board this browser had open last, and the list when there is none.
- **3-3, renaming:** the file follows the title.
- **3-4, deleting:** a bin with Restore, removed for good after 30 days.
- **3-5, duplicate:** yes. The three defaults were accepted with it: a new board opens as "Untitled board" with the name ready to type and is written at its first edit; the list is ordered most recently changed first; two boards with one title show their file names.

## The owner's answers (7 December 2026)

- **A save says which board it is for.** Chosen over the server remembering the names it renamed away from. The owner expects the older tab to take the board's new name; it does, at once when only the file's name changed, and after Reload when the title was changed in another tab (the reload is built with the addresses of step 3c).

## The owner’s answers (8 December 2026)

- **Leaving the rename field by a click: settled as it is.** The owner was told what each way of leaving does now (a changed title kept by a click on a control leaves the focus there; kept by a click on empty space puts it on the renamed row; an unchanged title left by a click on the search field puts the focus on the row’s Actions button, so the field is clicked twice; a changed title kept by a click on another row’s Actions button opens that menu only at a second click) and answered that this is the intended behaviour. The alternative recorded under "Review of 4e" in the Slice 4 plan is not taken up.
- **The item under the pointer and the item the keyboard is on look the same, in both menus: to be changed.** The owner used the menus the same day and found it annoying. The pointer is to move the focus, so that one item is highlighted: see "After the slice: the pointer moves the focus in both menus".
- **The drawing of the Boards menu: approved.** The owner also said not to dwell on styling: one large styling pass comes when all the slices are done, and the look of every step will change then. The look notes recorded with the reviews (where the menu’s arrow sits, the save status wrapping at 800 px, the sentence about the first 50 results standing at the foot) are left for that pass.
- **A list left showing in a second window acts on the board that has the name now: to be closed.** Each action is to carry the board’s id, and the server refuses when the file holds a different board. Rare, and taken as cheap hardening. The rules (K1 to K7) and the build are recorded under "After the slice: the list’s actions carry the board’s id" when it is merged. Restore needs none: a bin entry’s name holds the second it was deleted, so a row left on screen cannot come to name another board. The coordinator had said four routes would change; it is three.

## After the slice: the list’s actions carry the board’s id

Asked for by the owner on 8 December 2026 (see their answers above), to close a known limit of step 3c-2: a list left showing in one window, while in another its board is renamed and a different board takes the old name, acted on the board that has the name now.

**Rules.**

- K1. Rename, Duplicate and Delete are JSON whose `id` is the id the list’s row had: a string, or `null` when the row had none (a board that cannot be read, or that another program holds). Rename’s body is `{ "id": …, "title": … }`; the other two send `{ "id": … }`.
- K2. A body that is not JSON, has no `id`, or has an `id` that is neither a string nor `null` is answered `400 bad-request` and changes nothing. A body over the size limit of a save is `413`, as a save is.
- K3. When the id is a string, the server can read the id of the board the file holds now, and the two differ: `409 { "ok": false, "error": "other-board" }`, and nothing in the folder changes, byte for byte and time for time.
- K4. In every other case the action does what it did before, with the same answers: equal ids; a `null` id; a file that is gone, held, unreadable or from a newer Yuriful.
- K5. The comparison and the action are one step: nothing else the server does to that file can come between.
- K6. The list sends the row’s id. On `other-board` it behaves as for every refusal (rows loaded again, the title field closed, the focus where a refusal puts it) and the foot says, as an alert: "“`<name>`” is a different board now. Nothing was changed."
- K7. Nothing else changes. Restore carries no id: a bin entry’s name holds the second it was deleted, so a row left on screen cannot come to name another board.

**Built** by Opus, tests first. The comparison sits in `actionTarget` in `server/vault.ts`, inside the same `serial` step as the action and on the same bytes; a differing id is caught before the board is checked against its history, so not even a history line is written for a file the server had not yet read. The three routes read a JSON body under the size limit of a save. `ActionAnswer` gains `other-board`, and `actionRefusal` now ends in a check that every kind of refusal is handled.

**Tests,** each failing before the change where it should: `server/boardActionIds.rules.test.ts` (94: three actions by six kinds of id by five states of the file, the two-windows case, and a board the server had already read; 50 failed before, the 44 that expect today’s answers passed, held against a recording of the unchanged code in `server/boardActionIds.today.json`); seven in `src/persistence/listActions.rules.test.ts` (the sentence, and the id in each body); and in `e2e/boardListActions.spec.ts` three in each of the three kinds of folder (the row left on screen for Delete, Rename and Duplicate; Delete on a held and on an unreadable row sending `null`; a rename kept by following a link carrying the id). Existing helpers that call the routes now send the id a freshly read list would show; no check was weakened. Two breaks made on purpose and restored: the comparison taken out of Delete (three server tests and the browser test fail), and the list sending `null` for every row (two browser tests fail; no unit test does, since they test the sending and not the page).

**Left as it was, and said by the implementer:** a Delete that waits behind a save which renames that same board still reads the board at its new name, where the id matches, and then moves the old name; if another board has taken that name in that moment, it goes to the bin, from which Restore brings it back. It needs a save and a delete of one board and a new board of the old name inside one turn of the line.

Checked by the coordinator on the merged tree: lint, typecheck, build, the unit tests (172 files, 4,162 passed, 48 skipped) and the whole browser suite (1,303 passed).

### Review

Sol on xhigh, on `198b10d4`, in its own copy, in one round of two parts: by use in two visible windows on six boards made through the app, then the server read against K2 to K5 with direct requests and held replies. The priorities are the coordinator’s.

| Finding | Priority | Why | What was done |
| --- | --- | --- | --- |
| The list is loading again (after a search is cleared, say) while in another window the row’s board was renamed and another took its name; Rename or the menu is opened on the row before that load arrives. The field or menu stays open over the row, which now stands for the other board, and the action goes to it | Low | It takes the name given to another board and a load that lands in the moment between opening and acting; the load was held back to show it. A rename is put right by a second one, a delete by Restore | Dismissed; known limit, beside the one about a title field opened as the list loads |
| A Rename or Duplicate waits behind a save that renames the same board, and a new board takes the old name before its turn: it acts on the first board at its new name and is not refused | Low | The case the implementer left for Delete, in the other two actions: three things inside one turn of the board’s line. Nothing is lost | Dismissed; said under "Left as it was" for all three |
| A body over 64 MiB is `413`, where K2 says `400` | Wording | A request made by hand; the folder is unchanged | K2 and Expected behaviour now say so |
| README: an unreadable row offers only Delete | Wording | The sentence named Duplicate for it too | Corrected, checked against `rowActions` by the coordinator |

What held: the two-windows case for all three actions (the alert, the rows true to the folder, the focus on the row’s Actions button, the folder’s bytes and times unchanged), and the same action again from the fresh row; a rename with no new board of the name; deleted and the name taken; deleted and restored; duplicated elsewhere; a rename kept by following another board’s link; a held file (`null` sent, the held-file refusal, and both actions once it was let go); an unreadable row; both paths of the comparison returning before any history, Markdown or remembered state was written; a save, an image and an action after a refusal answering as at the parent commit; a tab opening during a held Delete; empty, malformed and cut-off bodies changing nothing. Three breaks made by the reviewer: the comparison taken out of the path for unchanged bytes (one test fails), history written before the refusal (four fail), the comparison moved out of the board’s line (no test fails; the reviewer’s own probe of two requests at once does). K5 is therefore held by the note in the code and in Expected behaviour, not by a test.

On the sentence at the foot, the reviewer found "is a different board now" a little hard to follow for someone who missed the other window and still sees the same title in the list. Kept; told to the owner.

**Nothing above low: this is done.** The implementer’s note under "Left as it was" holds for Rename and Duplicate as for Delete.

## After the slice: the pointer moves the focus in both menus

Decided by the owner on 8 December 2026 after using the menus: two items highlighted at once, one under the pointer and one the keyboard is on, was annoying. Two reviews had recorded it as a known limit.

**Rules.**

- N1. In a row’s Actions menu and in the Boards menu an item is highlighted only when it has the focus. The highlight of the item under the pointer goes.
- N2. The pointer moving onto or over an item gives it the focus. A pointer that does not move changes nothing: a menu opened under a resting pointer keeps its first item, and when the arrow keys move the focus away from the item the pointer rests on, it stays where the keys put it until the pointer moves again.
- N3. The pointer leaving the menu leaves the focus on the item it was last on.
- N4. The keys carry on from the item that has the focus, however it came by it.
- N5. One place: `menuPointerMove` beside `menuKeyDown` in `src/ui/menuKeys.ts`, used by both menus.
- N6. Nothing else changes: a click, Enter, Escape, Tab, Home, End, the item focused on opening, the menu that says "Can’t reach Yuriful.", the marked row, and clicks with Ctrl, Shift or the middle button.

**Built** by Opus, tests first: one handler on each menu’s `pointermove`, and the `:hover` line taken out of the two highlight rules in `src/styles.css`.

**Tests,** two for each menu in each of the three kinds of folder, all twelve failing before the change: with the mouse (the pointer moved onto an item gives it the focus and it is the only one highlighted; out of the menu and the focus stays; Down moves on though the pointer rests; a small move takes it back; Home and End; Enter acts on the focused item, which for a row makes the copy and neither renames nor deletes), and opened by keyboard with the pointer already resting where an item appears (the first item stays the only one highlighted). What is highlighted is read from the backgrounds the browser computes. No existing test changed. Two breaks made on purpose and restored: the `:hover` highlight put back, and `mouseenter` on each item in place of `pointermove`; all twelve fail on each, the second because Chrome sends `mouseenter` to an item that appears under a still pointer.

**Decided by the implementer, taken as they are:** giving an item the focus from the pointer never scrolls the page; a finger moving over an item counts as a pointer, and a tap acts as before.

Checked by the coordinator on the merged tree: lint, typecheck, build, the unit tests (172 files, 4,162 passed, 48 skipped) and the whole browser suite (1,314 passed, 1 failed: `e2e/vaultCannotWrite.spec.ts:374` in the folder kind "other boards after", with `route.fetch: read ECONNRESET` in the test helper `ownBoardsOnly`, the same test and error as once before on `a77a399d`; that spec alone, three times over, passed 60 of 60. It drops an image into a folder that cannot be written and has nothing to do with menus).

### Review

Sol on xhigh, on `c58afe7a`, in its own copy, in one narrow round by use: 24 boards made through the app, both menus with real pointer moves and key presses at 1,280 px, at 480 px and at 200% zoom, against the parent commit. The priorities are the coordinator’s.

| Finding | Priority | Why | What was done |
| --- | --- | --- | --- |
| A click on the narrow strip inside the menu’s border, beside the items, takes the focus off every item: none is highlighted and Enter does nothing until the pointer moves onto one. The same at the parent commit | Low | A click that just misses an item; moving the pointer puts it right and nothing is lost | Dismissed; known limit, which the README’s sentence about one highlighted item needed |
| With the list scrolled, the menu of a row near the bottom opens upward and the list moves by 10 px. The same at the parent commit | Low | A person can meet it, but it is a small movement with nothing out of reach and nothing to do twice; taken as low and not medium, and of a kind with the look notes left for the styling pass. Moving the focus by pointer scrolled nothing | Dismissed; known limit |

What held: a pointer at rest leaving the focus where the keys put it, through opening, scrolling with the wheel, resizing and zooming; a move of one pixel taking it back; the separator line, and leaving the menu, keeping the last item; Enter following the one highlight in every mix tried, also with the pointer over Rename and the focus on Delete, and the other way round; each of the ten links of the Boards menu at both widths, the unreadable board among them; plain clicks, clicks with Ctrl, Shift and the middle button, a click without a move, a press dragged off an item, a double click on the button, taps on a touch screen, Tab, Shift+Tab and Escape; the marked row; "Can’t reach Yuriful."; the Appearance menu, the Jump to… panel and the layer list looking as before; forced colours the same as before. All twelve new tests failed with the `:hover` line put back, and with `mouseenter` in place of `pointermove`.

**Nothing above low: this is done.**

## After the slice: the browser test that failed now and then

Twice in a run of the whole browser suite (on `a77a399d` and on `c58afe7a`) one test failed, the same one, and never when its spec ran alone: `e2e/vaultCannotWrite.spec.ts:374` in the folder kind "other boards after", with `route.fetch: read ECONNRESET` in the helper `ownBoardsOnly` (`e2e/vaultProcess.ts`). The owner asked for it to be fixed on 8 December 2026.

**The cause,** found by Opus and shown outside the suite: the helper asks for the board list itself, from the test’s process, over connections Playwright keeps open between requests. The vault’s server closes a connection left idle for about six seconds (Node’s keep-alive of five, and its margin of one). That test’s reload asks for the list about 5.8 seconds after the page’s request before it when run alone, so under the load of the whole suite the request sometimes went out on a connection the server had just closed. The coordinator had guessed that the refused upload closed the connection; it plays no part. With a client that keeps connections open, a request sent at the server’s closing time failed 5 times in 7; with Playwright’s own client 1 in 6 and 1 in 20, with the suite’s exact message.

**Not something a person meets, as far as it was tried:** the failing request exists only in the helper. The sentence first written here, that a browser sends a request again by itself when a kept connection turns out closed, said more than was known; what the review saw is under "Review" below.

**The fix,** in the helper alone: its request is sent with `Connection: close`, so the server closes each of those connections after its answer and none is left to be reused. With it the probes failed 0 in 7, 0 in 6 and 0 in 20. What the helper filters is unchanged, and no check, wait or retry setting was changed. The failing test itself was never made to fail on demand; the evidence is the probe before and after.

Checked by the coordinator on the merged tree: lint, typecheck, and the whole browser suite (1,315 passed). The implementer also ran the spec five times over (100 passed). The unit tests were not run: no file they read changed.

### Review

Sol on xhigh, on `98a84948`, in its own copy, in the one round a change to tests gets.

**The cause holds.** The vault’s own Node server answers `/api/boards` before Vite sees the request, and closes an idle connection after 5 seconds and a margin of 1. In three runs alone the reload’s list request came 5.76 to 5.84 seconds after the first. With Playwright’s own client, 6 of 36 requests timed near the closing failed with a reset on a reused connection, none of them reaching the server; with `Connection: close`, 0 of 36.

**In a real browser,** without the helper: 72 tries, 12 each of reloading the list, opening the Boards menu, saving an edit, renaming from the list, dropping an image, and reloading with an edit not yet saved, each timed around the closing. Every one completed and every write reached the disk. Chromium met a reset twice (a board reload and an image upload), sent the request again by itself and got its answer; the page saw nothing. No save or rename happened to meet a reset, so what Chromium does with one there was not seen. With the server stopped on purpose, a save says "Can’t reach Yuriful.", keeps the edit in the tab and tries again by itself, as before.

| Finding | Priority | Why | What was done |
| --- | --- | --- | --- |
| The plan said a browser sends a request again when a kept connection turns out closed; that was seen for a reload and an image upload, not for a save | Wording | A sentence of the plan that claimed more than was tried | Corrected above |

What held: the helper filters as before, passes on the same status and a body that is not JSON as before, and differs in one header sent (`Connection`) and in the answer the page sees carrying `Connection: close` in place of `Keep-Alive`; a stopped server reaches the page as before, and the test of the Boards menu with Yuriful stopped passes in the three kinds of folder; no check, wait, skip or retry setting changed. Run by the reviewer: the spec three times over (60 passed), `e2e/vault.spec.ts` (45), the menu test with the server stopped (3).

**Nothing above low: this is done.**
