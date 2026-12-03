# Agent canvas: Spike 0

**Status:** brief for a throwaway spike, 2 December 2026. **Base:** the commit that adds [the specification](agent-canvas-spec.md).

A spike proves claims and measures numbers before any slice is planned. Its code is thrown away: it lives under `spike/`, on spike branches that are never merged. Its product is a report per lane, which the coordinator combines and takes to the owner.

## What the spike must answer

Each claim has a pass line. A claim that fails is a finding, not a failure of the spike: report exactly where it breaks and what that would cost a slice.

### Lane A: operations and Markdown (pure code, no browser)

**S1. A step can be recorded as operations.** (Spec rules 1 to 5.)
- Write `diffScenes(before, after)` and `applyOps(scene, ops)` over the `Scene` of `src/model/types.ts`. Operations are: add a record, remove a record, set named fields of a record, change stacking order.
- *Pass:* `applyOps(a, diffScenes(a, b))` is equal to `b` by `sceneEqual` (`src/model/doc.ts`), and the result passes `parseDoc`, for every pair of consecutive scenes found in the frozen references (`src/editor/testing/fabric-reference/*.json`, `e2e/fabric-reference/**/*.json`) and for 200 seeded random edit sequences of at least 30 edits each over frames, images, texts (compact and `blocks` forms), captions and wires.
- *Measure:* the size in bytes of the operations for moving one item, restacking one item and changing one word, on a board of 500 items. A move must not cost a copy of the whole board.
- *Answer in words:* where in `src/editor/Editor.ts` operations would be taken. Typing is saved as it happens while history is recorded when the edit ends, so "per undo step" and "per save" are different places. Say which one works, which does not, and why, with the line numbers that decide it. Change no app code to find out.

**S3. Text can be written as Markdown and read back.** (Spec rule 10.)
- Write `blocksToMarkdown`, the inverse of `markdownToBlocks` (`src/model/markdownPaste.ts`). Underline and a font on a range are written as `<u>…</u>` and `<span data-font="serif">…</span>` (decision D2), and read back.
- *Pass:* for 200 seeded random valid block trees (every block type, nesting up to the stored limit, every mark), and for every input in `src/model/markdownPaste.test.ts`, reading back what was written gives blocks equal to the original in canonical form. Every row of `src/model/testing/literalCases.ts` is written so that it reads back as the same literal text.
- *Report:* every shape that does not survive, each with the smallest example. Expect trouble with empty paragraphs, blank lines between list items, text that starts with a marker, backticks inside code, and links to frames.

**S7. Saving a note changes only the lines that were edited.** (Spec rules 65 and 66.)
- Read a Markdown file into top-level blocks, each remembering its exact source text. Markdown the text model cannot hold (a table, an embedded image, raw HTML, a footnote, front matter) is kept as a raw block. Write the file back from the blocks, re-serializing only the blocks that changed.
- *Pass, on ten real files:* `README.md`, five files under `docs/`, and four `SKILL.md` files under `.claude/skills/` (they have front matter). (a) Read and written with no edit, the file is byte-for-byte the same, including its line endings and final newline. (b) After changing one word in one paragraph, `git diff --no-index` shows that line and no other.
- *Measure:* for each file, what share of its lines ended up in raw blocks. That share is what a person could not edit richly in a note card.

### Lane B: the server (Node, and a real browser for timings)

**S2. Saving through a local server is fast enough.** (Spec rules 17, 21 and 24.)
- A minimal Node server that stores one board as a file with one record per line and a fixed key order, image bytes as files beside it, written by temporary file and rename, with a revision check on save. A browser-side store that implements the `BoardStore` interface of `src/persistence/boardStore.ts` over HTTP.
- *Measure, in Chromium through Playwright, medians of ten runs,* for a board of 200 images of about 500 KB each and 300 texts: first save, a later save after moving one item, and a cold load, each against the same operation on today's IndexedDB store. Report two ways of loading images (all bytes with the board, as today; or addresses the page fetches as it draws) with their numbers.
- *Pass:* a later save is under 100 ms and a stale save is refused without writing. Report the others as numbers; there is no pass line for them yet.
- *Measure:* the lines changed in the board file after moving one item (it should be one).
- *Confirm on this machine (Windows, NTFS):* a rename over a file that another process has open for reading. Say what happens.

**S8. The server notices a file changed outside it.** (Spec rules 20, 67 and 77. Added to the spec's list by the coordinator.)
- *Measure:* the delay between an outside change to a `.md` file and the server knowing, for a plain overwrite, for a save by temporary file and rename (how many editors save), for a new file, a deletion and a rename. Use Node's own file watching first; say whether a library is needed and why.
- *Pass:* every kind is noticed within one second, with no missed and no doubled event across 100 changes of each kind.

**S6. Agents can connect.** (Spec rule 14.)
- An MCP server with three tools: one returning text, one returning an image, one taking an argument. Offer it over stdio and over Streamable HTTP on `127.0.0.1` with an access token.
- *Pass:* a client script connects each way, lists the tools, calls each and receives the image intact (compare bytes).
- *If the `claude` and `codex` command-line tools are installed:* connect each to the server with configuration given on the command line for that one run, changing no user-level settings, and have it call the image tool once on the cheapest model available. One short call each, on a synthetic image, nothing from the owner's data. If either needs a login, a prompt or a change to user settings, do not proceed: report what it needs.
- *Not in reach of the spike:* connecting from inside T3. Write the three steps the owner would follow to try it by hand.

### Lane C: pictures (real browser)

**S4. A picture of each frame can be saved with the board.** (Spec rule 33.)
- Use `src/editor/renderFrameBitmap.ts` as it is.
- *Measure, in Chromium through Playwright, medians of ten runs,* for frames holding 10, 30 and 60 items (mixed images and text cards, some turned): milliseconds to render and encode one frame, and bytes, as PNG and as WebP, at 1 and at 0.5 of scene scale. Say how long the page is unresponsive while it happens.
- *Report:* whether a save of a board that changed one frame can afford to redraw that frame's picture every time, with the numbers that decide it.

**S5. A model can point at what it sees.** (Spec rule 32.)
- Draw a short label on every item of a frame's picture. Try the stored ids against short codes (two or three characters), and at least two label styles.
- Three frames built to look like real use: twelve images of mixed shapes packed closely; seventeen text cards; a mixed frame with overlapping and turned items. Draw the images in code (varied colours and shapes); do not fetch anything.
- *Measure:* at picture widths of 512, 768, 1024, 1536 and 2048 pixels, read each picture yourself with your image input and write down which label you see on which item. Score against the truth. Say which model did the reading.
- *Pass line to find:* the smallest width and label style at which every label is read correctly on all three frames.

## Rules for every lane

1. **You are unattended.** Take no step that asks a person for approval, opens the in-app browser preview or needs a login. If a step needs one, skip it and report what it needs.
2. **Throwaway code only.** Everything you write goes under `spike/<lane>/`. Do not change anything under `src/`, `e2e/` or `docs/`, and do not change `package.json` scripts. A lane that needs a package installs it in its own checkout and names it, with the reason, in its report.
3. **Do not touch Git state.** No commit, branch, stash, reset or push. The coordinator commits your work.
4. **Never use the owner's board or dev server.** Do not start, stop or touch anything on port 5173. Browser tests run in isolated contexts with seeded data. Use the port given in your brief for anything you serve. Stop every process you started before you finish; identify it by its own process id, never by a broad kill.
5. **No cleanup of files.** Leave everything you made where it is and list the paths.
6. **Reuse before writing.** Use `parseDoc`, `serializeDoc`, `sceneEqual`, `markdownToBlocks`, `parseBlocks`, the `BoardStore` interface and `renderFrameBitmap.ts` as they are. Say which rules you reused and which you wrote.
7. **Write the report as you go,** to `spike/<lane>/REPORT.md`, so that a run cut short still leaves its findings.
8. **A measurement states how it was taken:** the command, the machine facts that matter, the number of runs, the median and the spread. Never report a number you did not observe.
9. **Stop when the claim is answered.** This is not the feature. No polish, no options nobody asked for.

## What each report contains

For each claim: **holds**, **holds with conditions** or **fails**; the evidence (commands and numbers); what surprised you; and what the slice plan must account for because of it. Then: the packages you added, the files you wrote, the commands to run everything again, and anything you could not do with the reason.

## After the lanes report

The coordinator reads every report against the code, reruns the commands that decide a claim, and writes one combined finding for the owner: which spec rules stand as written, which need changing, and the numbers the slice plans will copy. An independent reviewer is brought in only where a result is surprising or decides a large piece of work.
