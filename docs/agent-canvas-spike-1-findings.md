# Agent canvas: Spike 1 findings (real Markdown for note files)

**Status:** finding, 2 December 2026. Decision D11 settled that a note file is real Markdown, and asked for claims S3 and S7 of [Spike 0](agent-canvas-spike-0-findings.md) to be proven again with it before Slice 5 is planned. This spike did that. It was written by Gemini 4 Neon on high in its own checkout. The coordinator read the report and reran its test command: 3 files and 8 tests passed, and the results file for the standard shows 651 of 652 examples surviving. No independent reviewer was used: the code is throwaway, and what the spike leaves open are owner decisions.

The code stays on branch `t3/markdown-notes-spike` (commit `0b754d0c`), under `spike/markdown/`, never to be merged. Its `REPORT.md` holds every command, number and example. Machine: Windows 11, Node 24.19, tests run in Node, not in a browser.

## Verdicts

| | Claim | Verdict |
| --- | --- | --- |
| M1 | A Markdown file reads into the app's blocks, and what the app cannot show is kept exactly | **Holds** |
| M2 | Every shape a text can hold is written and read back the same | **Holds with conditions**: seven shapes remain, each with a known cause |
| M3 | Saving changes only the edited lines | **Holds with conditions**: hand-wrapped paragraphs need an owner decision |
| M4 | The Markdown standard's own examples read without error | **Holds** |
| M5 | A reader exists that gives what M3 needs | **Holds** |
| M6 | Every Markdown construct has a mapping or a question | **Holds**: nine questions for the owner |

## What each claim showed

**M1. Reading.** All eight kinds of block and all six marks read, including decision D2's `<u>` and `<span data-font>` tags. Tables, front matter, footnotes, other HTML, web links, images, headings of level 4 to 6 and hard line breaks are kept as raw blocks holding their exact lines.

**M2. Writing and reading back.** Twelve of the seventeen shapes that failed in Spike 0 now survive, among them bold with italic, strikethrough, code with another mark, marks inside a word, words holding marker characters, and blocks inside list items. All 63 combinations of marks survive, and so do 300 of 300 seeded random texts free of the remaining shapes. Among 9,236 inputs of the paste tests, every failure is one of the seven below; none is unexplained.

The seven that remain are places where the editor can hold something Markdown cannot say:

1. A link to a frame. Markdown has no such link, and a note may sit on several boards.
2. An empty paragraph. In Markdown a blank line separates blocks; it is not a block.
3. Spaces at the start or end of a paragraph or heading. Markdown drops them.
4. Bold, italic or strikethrough that starts or ends with a space.
5. A mark inside a word whose edge meets punctuation, such as an italic `!` between two letters.
6. A checklist item that is empty or starts with something other than words.
7. A text at the app's size limits.

**M3. Saving.** Fifteen real files (4,057 lines) come back byte for byte when read and written without an edit, in both line endings. A one-word edit changes exactly one line in all 203 unwrapped paragraphs, 224 headings, 631 list items and 7 quotes tried, and in a checklist item, a ticked box and a code block that names its language. 13.8% of lines are kept raw, 2.7% of them only because they hold a web link. 75 paragraphs (6.9% of lines) are wrapped by hand, and what an edit to one rewrites depends on a choice:

| On an edit to a hand-wrapped paragraph | One-word edits that change one line | Worst case |
| --- | --- | --- |
| Put the paragraph on one line | 0 of 75 | 9 lines become 1 |
| Wrap it again at its old width | 48 of 75 | 9 lines rewritten |
| Keep every line break the edit did not touch | 74 of 75 | 1 line becomes 3 |

**M4. The standard.** All 652 examples of CommonMark 0.31.2 and the 9 strikethrough and checklist examples of the GitHub flavour read without error. 651 and 9 read, write and read back the same; the one that does not is a paragraph starting with a tab written as a character code.

**M5. The reader.** `mdast-util-from-markdown` with the extensions for strikethrough, checklists, tables, footnotes and front matter: 23.9 KB added to the app when compressed (measured), MIT licence throughout, the same code in the browser and in Node, and the line and column of every part of the file, which is what made the one-line saves inside lists and quotes possible. Compared with `@lezer/markdown` (2.5 KB smaller, but leaves the decoding to us), `markdown-it` (twice the size, no positions inside a line) and the app's own grammar (not Markdown).

## What the plan for Slice 5 must account for

- A file from outside can be slow to read: unescaped brackets made a 500 KB file take minutes. The slice needs a size limit or reading off the main thread, and opens what is over it as raw text.
- A divider as the first block is written `***`, never `---`, which would read as front matter.
- Positions are needed for each list item and each block inside a quote, not only for top-level blocks.
- A single `~` is not strikethrough (`~100 ms`), as in Obsidian.
- The note reader is its own module; paste and the typing shortcuts are not touched.
- Structural edits to a file (adding, deleting, splitting, merging or reordering blocks) were not measured. Only edits in place were.

## Questions for the owner before Slice 5 is planned

These are judgements about what a person expects. They went to the owner on 6 December 2026 with one worked example each; the answer is given under each question. All nine are answered.

1. An edit to a hand-wrapped paragraph: one line, wrapped again, or line breaks kept.
   - **Answered: the lines of such a paragraph are shown as separate lines in the card.** The question of wrapping again then does not arise: an edit changes the line it is on. Standard Markdown joins those lines when it shows them; this is a choice about how a note is shown, and nothing in the file changes. How a line break made in Yuriful is written belongs to question 2.
2. A hard line break inside a paragraph: raw, two paragraphs, or a new kind of break in the editor (which Shift+Enter could then make).
   - **Answered: a new kind of break in the editor.** Shift+Enter makes a line break inside a paragraph, list item or quote, on canvas texts as well as in notes, so a text behaves the same before and after Turn into note. A break made in Yuriful is written to a note file as a plain new line, as it would be typed in Obsidian; a strict Markdown reader joins such lines. A break already in a file keeps the form it has (two spaces, a backslash or a plain new line).
3. Headings of level 4 to 6: raw, shown as level 3 and saved as they were, or new heading levels.
   - **Answered: raw.** `#### Pressing notes` is shown as that text and kept exactly.
4. Web links and frame links: web-link paragraphs raw, web links added to text, or both kinds now.
   - **Answered: web links are added to text, and frame links stay out of note files until Slice 14.** The plan needs a rule for Turn into note on a text that holds a link to a frame.
5. An image in a note: raw, a preview, or full editing.
   - **Answered: the picture is shown, and clicking it shows its line as text that can be edited,** as Obsidian does; clicking away shows the picture again, for whatever the line now names. A line edited into something that is not an image becomes ordinary text. The picture cannot be cropped or resized in the card. An image inside a sentence stays as text, and so does one whose file is missing. Only files inside the vault are shown; nothing is fetched from the web.
6. Nested quotes: keep (already works to six levels) or flatten.
   - **Answered: keep.**
7. A numbered list starting at 0: raw or allowed.
   - **Answered: allowed.**
8. An HTML comment: shown as raw text, or kept and dimmed.
   - **Answered: kept and dimmed.**
9. The shapes Markdown cannot say (2, 3, 4 and 6 above) on Turn into note and on save: tidied quietly, or refused with a warning. And whether a new code block can name its language.
   - **Answered: tidied quietly.** A blank line used as spacing and an empty checklist item are dropped, and a space at the edge of bold, italic or strikethrough moves outside it.
   - **Answered: a new code block cannot name its language.** A code block that names one in the file keeps it when its code is edited.

## Not measured

- The reader inside a real browser tab. It built for the browser with no Node-only code, but no browser test ran.
- Real files with checklists or footnotes: none of the fifteen had any, so both were tested on written examples.
- Structural edits to a note file, and two edits at once from inside and outside the app.
