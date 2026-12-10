# Agent canvas: Spike 0 findings

**Status:** combined finding, 2 December 2026. The spike ran from [its brief](agent-canvas-spike-0.md) in three lanes, each implemented by Claude Opus 5.5 on high in its own checkout. The coordinator read every report against the code and reran the commands that decide each claim. No independent reviewer was used: the one surprising result (S3) is a fact about the existing grammar that the lane's tests pin down, and what it leaves open is an owner decision, not a question of correctness.

The spike code is throwaway and stays on its own branches, never to be merged:

| Lane | Branch | Commit | Report |
| --- | --- | --- | --- |
| A: operations and Markdown | `t3/canvas-ops-markdown-spike` | `2d2cd0d0` | `spike/lane-a/REPORT.md` |
| B: server, file watching, agents | `t3/server-board-storage-mcp` | `c75616db` | `spike/lane-b/REPORT.md` |
| C: pictures and labels | `t3/measure-picture-render-labels` | `6d313eb8` | `spike/lane-c/REPORT.md` |

Machine for every number: Windows 11, Intel Core Ultra 7 270K Plus, NVMe SSD, Node 24.19, Playwright's Chromium 159 (headless).

## Verdicts

| | Claim | Verdict |
| --- | --- | --- |
| S1 | A step can be recorded as operations | **Holds**, taken when the board saves |
| S2 | Saving through a local server is fast enough | **Holds with conditions** |
| S3 | Text can be written as Markdown and read back | **Holds only for the app's own narrow grammar.** Opens decision D11 |
| S4 | A picture of each frame can be saved with the board | **Holds with conditions** |
| S5 | A model can point at what it sees | **Holds with conditions** |
| S6 | Agents can connect | **Holds**; Codex not shown end to end |
| S7 | Saving a note changes only the edited lines | **Holds** with the existing grammar; to be proven again under D11 |
| S8 | The server notices a file changed outside it | **Holds** |

## What each claim showed

**S1. Operations.** 1,380 pairs of consecutive scenes from the frozen references and 8,000 random edits (200 sequences of 40) replay exactly, and every result passes `parseDoc`. On a 500-item board of 199 KB, moving one item is 74 bytes of operations, restacking one is 60, and changing a word in a plain text is 76. Working out the operations for one move takes 1 to 1.5 ms. Operations must be taken in the save path (`src/persistence/autosave.ts`, where `getDoc` is called), not in `commit`: typing saves without a history step, undo and redo save without going through `commit`, and coalescing rewrites the last history step. `getDoc` already leaves out an unfinished gesture or open crop.

**S2. The server.** On a board of 200 images (100 MB) and 300 texts, medians of ten runs:

| | IndexedDB today | Local server |
| --- | --- | --- |
| First save | 145 ms | 639 ms |
| A later save after moving one item | 2.6 ms | 7.9 ms |
| Cold load, all bytes with the board | 149 ms | 193 ms |
| Cold load, page fetches each image by address | n/a | 32 ms |

A stale save is refused without writing. Moving one item changes one line of 511 in the board file, and reading the file and writing it again gives the same bytes. The conditions:

- On Windows, a rename over the board file fails while any other process has the file open. The reader keeps seeing the old content and nothing is torn. The server retries, then reports busy through the existing save state.
- Image bytes are uploaded as `Blob`. As `ArrayBuffer` the first save took 3.9 s and froze the page for up to 1.9 s.
- The app and the server's interface are served from one origin. Chromium refuses requests to this machine from a page that came from elsewhere.

**S3. Markdown.** A writer was built as the inverse of `markdownToBlocks`. Where that grammar can express a shape it is exact: 200 of 200 random texts free of the listed shapes survive, and so do 9,098 of the 9,236 inputs of the existing paste tests. But the grammar is the typing-shortcut grammar, not Markdown, and seventeen shapes cannot be written and read back with it. The ordinary ones: bold and italic on the same words; strikethrough; code together with another mark; a mark starting inside a word or straight after a tag; words that contain a marker (a backslash stays in the text); a code block, quote or divider inside a list item; two lists of one kind side by side. Every failure in every test set contains one of the seventeen, each pinned with its smallest example. The two tags of decision D2 (`<u>`, `<span data-font>`) work.

**S7. Note saving.** Ten real files are byte-identical when read and written without an edit, in both line endings. All 432 one-word edits to a paragraph and all 172 to a heading change exactly one line; 142 of 144 edits inside lists do. 10.8% of lines are raw blocks (tables and front matter). A further 12.9% are lines wrapped by hand, which this grammar reads as separate paragraphs where Markdown joins them.

**S8. File watching.** 100 outside changes of each of five kinds (overwrite, save by rename, create, delete, rename): the slowest was noticed in 100 ms, none missed, none doubled. Node's own `fs.watch` is enough, behind a layer that waits 50 ms for quiet and compares content (one save can raise seven raw events), with a rescan when the system's buffer overflows. Linux, for hosting, was not measured.

**S6. Connecting.** A client script connects over stdio and over HTTP with a token, lists the tools and receives an image intact at 7.7 KB and at 1.9 MB. Requests with no token, a wrong token, or from a web page are refused. Claude Code connected end to end on one short call and named the picture's colours. Codex connected and called the tool, but its own approval rule refuses tool calls in a run with no person present; that run was stopped there. Connecting from inside T3 was not in reach of the spike; Lane B's report gives three steps to try it by hand.

**S4. Frame pictures.** When a frame's photos are already decoded, redrawing its picture after a change takes 50 to 90 ms for 60 items. When they are not (the first picture after opening a board, or after the browser dropped them), the draw freezes the page for 0.3 to 0.7 s with 20 photos and 0.8 to 1.9 s with 39, whatever the picture's size. Encoding with `toBlob` never blocked the page; `toDataURL`, which the frame tour uses today, does. A 60-item frame at half scale is about 110 KB as WebP against 3.7 MB as PNG at full scale. Decoding photos off the main thread at picture size removed the freeze at half scale (38 ms).

**S5. Labels.** Two-character codes were read correctly on all 21 pictures tried (308 labels), down to 256 pixels wide, in both label styles. Full stored ids (36 characters) fit only at 2048 pixels, because the labels cover each other. The implementer (Claude Opus 5.5) did the reading; the coordinator (Claude Fable 5.2) read two of the 256-pixel pictures without having seen the layouts and got the same labels. At 256 pixels the labels read but cover most of what they label; card text becomes readable around 1024.

## What changes in the specification

Applied in the same commit as this document:

- **Rule 3:** operations are taken when the board saves, by comparing the last saved board with the one being saved. History is therefore recorded per save, and the board's title and appearance get an operation of their own.
- **Rule 32:** labels are short codes of two or three characters, unique on the board, and the text form carries the same code. The stored id stays the item's identity.
- **Rule 33:** a frame's picture is drawn after the save is written, never as part of it, and a frame whose photos are not ready is drawn later.
- **Rule 24:** on Windows a save retries its rename, then reports busy.
- **Rule 10** is marked as waiting on decision D11.

## Decision D11 (needed before Slice 5)

**What a note file is.** Spec rule 10 assumed notes could reuse the grammar the app already has. S3 shows that grammar cannot hold ordinary Markdown.

- **A. Notes are real Markdown** (the CommonMark standard with the common additions for strikethrough and checklists, which is what Obsidian and agents write). A second reader and writer for note files; paste and the typing shortcuts stay exactly as they are. *Adds:* someone else's grammar to follow, probably through a library; a mapping from each Markdown construct to a block, a raw block or a refusal; and S3 and S7 proven again with it in a short second spike before Slice 5.
- **B. Extend the existing grammar** until it covers the missing shapes. *Adds:* changes to paste and to the typing shortcuts, which are settled rules with pinned literal cases, and still no guarantee that files written elsewhere read correctly.
- **C. Keep the grammar.** A note card offers only what it can express. *Adds:* a rule for Turn into note on text that holds any of the seventeen shapes; files written elsewhere show their markers as characters and their wrapped lines as separate paragraphs.

## Numbers the slice plans will copy

| What | Number | Slice |
| --- | --- | --- |
| Operations for one move, 500-item board | 74 bytes; 1 to 1.5 ms to work out | 1 |
| A later save through the server | 8 ms (pass line was 100 ms) | 2 |
| First save, 100 MB of images | 0.6 s, uploaded as `Blob` | 2 |
| Cold load, all bytes | 190 ms; 600 ms until every image has decoded | 2 |
| Wait for quiet before acting on an outside change | 50 ms; slowest notice 100 ms | 5 |
| Raw share of real Markdown files | about 11% of lines (tables, front matter) | 5 |
| Frame picture format | WebP at half scale: about 110 KB, 65 to 120 ms to encode off the main thread | 6 |
| Label codes | two characters, fixed pixel size, readable from 256 px; 1024 px when the model must read card text | 6 |

## What each slice plan must account for

- **Slice 1:** take operations per save. A proposal accepted in the tab is one `commit`, so it is one undo step and lands in the next save; the proposal's own record, not the save, is what names the agent.
- **Slice 2:** the Windows rename retry; `Blob` uploads; one origin for app and server; the revision is a hash of the board file, so a change made outside shows up as a new revision. Keep loading all bytes with the board at first, so the existing store tests run unchanged against both stores; loading by address is faster (32 ms) but changes the `BoardStore` interface and can follow.
- **Slice 4:** how an item gets its short code (stored on the item, or worked out from its id) is decided in this slice's plan. It is hard to change once agents and boards rely on it.
- **Slice 5:** decision D11, then a short second spike. The watcher needs its settle layer, a rescan on overflow and a way to ignore the server's own writes. Whether hand-wrapped lines join into one paragraph, and what an edit to such a paragraph rewrites, are judgement rules for the owner.
- **Slice 6:** draw pictures after the save and off the critical path; decode photos off the main thread at picture size, which needs a small change to `renderFrameToCanvas`; never `toDataURL`.
- **Every slice with agent tools:** mark read-only tools as such, so each agent program can allow them by its own policy.

## Not measured

- The picture freeze in a normal Chrome window on real photographs. The numbers are from a headless browser and photos drawn in code.
- Label reading by models other than the two Claude models, and on frames of 30 to 60 items.
- Codex end to end, and any connection from inside T3.
- File watching on Linux.
- Whether the `ArrayBuffer` upload freeze happens without Playwright attached.

## Housekeeping

- Packages: none added to the repository. Lane B installed `@modelcontextprotocol/sdk` and `zod` under `spike/lane-b/` only.
- Lane B made one short paid call through Claude Code (haiku, $0.0046) and one Codex call, as its brief allowed.
- Generated pictures (50 MB) and Lane B's synthetic vaults in the system temp folder are not committed; the reports' commands regenerate them.
