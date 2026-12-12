# Agent canvas, Slice 8: frames with layout

**Status:** rules F1 to F7 settled (spec section 9.1, 8 December 2026). The three sizing questions were answered on 10 December 2026 (F8 to F10, see "Sizes the owner settled"). **Base:** `spike/agent-canvas-0` at `76468372`. **Reads with:** [the specification](agent-canvas-spec.md) (section 9, rules 56 to 61, and 9.1), [the layout drawings](agent-canvas-layout-questions/make.cjs), [Expected behaviour](expected-behavior.md) (frames, ownership, transforms) and [the engineering reference](engineering-reference.md).

"Spec rule 57" means a rule of the specification. "F4" means a settled rule of spec section 9.1. Plan rules below are Y1 to Y40.

## What changes for the person using the canvas

- **A frame can keep its contents arranged.** Select a frame and choose Column, Grid, Masonry or Rows. What it owns is put in order where it stands, as one undo step, and stays arranged from then on. Freeform stays the default, and a freeform frame behaves exactly as today.
- **You reorder by dragging.** Drag a card inside the frame and the others make room before you let go. Drag one in from outside and it takes the place it is held over; drag one out and the rest close up.
- **The frame decides sizes.** A card in a column is as wide as the column. A tilted card keeps its tilt. In masonry and grid, pulling a card's side handle makes it two columns wide.
- **The frame keeps the height you gave it.** Contents that outgrow it run past the bottom edge; nothing under the frame is pushed.

## Sizes the owner settled (10 December 2026, spec section 9.1)

1. **F8. Columns are a number you set.** A masonry or grid frame starts with three; widening the frame widens the columns and never adds one.
2. **F9. Rows have a size you choose:** Small, Medium or Large.
3. **F10. A grid's cells are squares, and a tall note stretches its row.**

What the plan adds to make them work (small; in the decisions note):

- **Z1. Stored on the frame,** like `layout`: `columns?: number` (a whole number from 1 to 8; absent means 3) and `rowSize?: 'small' | 'large'` (absent means Medium). Both stay when the layout is switched or turned off, so switching back restores them.
- **Z2. The row heights** are Small 120, Medium 180 and Large 240 board units, three constants for the styling pass. The engine still takes `rowHeight` as a number; the editor passes the constant.
- **Z3. The controls** sit under the layout control in the frame's panel and follow its guards (Y19): a Columns stepper (1 to 8) when the layout is Masonry or Grid, a Small, Medium, Large choice when it is Rows. Each change arranges the frame again and is one undo step.
- **Z4. Grid (Y10),** built in Step 8c. `columns` equal columns of square cells, filled left to right, top to bottom in order. A row is as tall as a square, or as its tallest text card at the column's width when that is taller. An image is fitted to the column's width, brought down to the row's height when it is taller, and centred in its cell. A text card takes the column's width and sits at the top of its cell. A piece with `span: 2` takes two cells side by side, starting a new row when one cell is left; with one column `span` is ignored. `indexAt` uses the left and right halves (Y12).
- **Z5. Columns arrive with Masonry in Step 8b** (the stepper is needed as soon as Masonry is offered); the row size arrives with Rows in Step 8d; Grid in Step 8c.

## Decisions made in this plan (reported to the owner; small unless marked)

1. **The order of a layout frame's contents is their stacking order.** No second order is stored. Cards in a layout frame never overlap, so the stacking order among them shows nowhere else; the layer list shows them in the order they are arranged.
2. **A card that runs past the frame's bottom edge still belongs to the frame** (F3). In a layout frame a card leaves only when you drag it out or delete it; in a freeform frame the existing rule is unchanged.
3. **Arranged positions are stored like card sizes are:** opening a board writes nothing, and a position that differs on this computer (another font, a board an agent made) is corrected on screen and stored with the next save that changes the board.
4. **A locked card in a layout frame is arranged like the others.** It still cannot be dragged.
5. **Align and distribute are off** for a selection that holds a card in a layout frame, since the frame would put the cards straight back.
6. **A layout frame is read in its own order** by the reading tools and the Markdown beside the board, not by rows of where things sit.
7. **Nothing moves with an animation yet.** Cards jump to their places; easing is for the styling pass.

## Rules

### What is stored (Step 8b; spec rules 56, 57)

- **Y1.** A frame has an optional `layout`: `'column'`, `'grid'`, `'masonry'` or `'rows'`. Absent means freeform. A value this build does not know is dropped on load and the frame is freeform; the board is never refused for it.
- **Y2.** An image or a text has an optional `span: 2` (F7). It is dropped on load when it is anything else.
- **Y3. Order.** A layout frame's contents are arranged in the order they stand in `objects`, first to last. A caption is not counted; it goes with its image (spec rule 60).
- **Y4.** Both fields follow the path `locked` follows: `types.ts`, `parseFrame` and `parseObject` in `doc.ts`, `storable`, the editor's `Meta`, `createFrameProxy` and `toFrameRecord` in `objects.ts`, duplicate and paste, `makeFrame` in the test kit. Operations and the board file need no change (they carry every key). A frame's preview signature includes its `layout`.

### The arrangement (Step 8a, pure; spec rule 56, F1, F2, F5, F6, F7)

- **Y5. One pure function arranges a frame.** `arrange(frame, settings, pieces, fit)` returns a rectangle for each piece, in order. It knows nothing of images, text or captions: `fit(id, width)` gives the size a piece's place takes when its item is fitted to a slot that wide. The editor supplies `fit`; the tests supply a table.
- **Y6. Inside edge and gaps.** Places start `LAYOUT_PAD` (16) inside the frame's left, top and right edges and are `LAYOUT_GAP` (12) apart. Both are single constants for the styling pass. A slot is never narrower than `LAYOUT_MIN_SLOT` (24): in a frame too narrow for its padding and columns, places still start `LAYOUT_PAD` inside the left edge, keep their gaps, and run past the right edge instead of shrinking to nothing.
- **Y7. Column.** Every place is as wide as the frame's inside. Places are stacked top to bottom in order.
- **Y8. Masonry.** `columns` equal columns. Each piece in turn goes to the shortest column, the leftmost when two are equal, under what is already there. A piece with `span: 2` goes to the pair of neighbouring columns whose taller side is lowest, the leftmost pair when equal, and both columns continue under it. With one column, `span` is ignored. Order is the order pieces are given in, not their position: a place that comes later can sit higher in another column, and an item dropped on the lower half of a place takes the next position in the order, which may be in another column. This is the prototype the owner chose from ([make.cjs](agent-canvas-layout-questions/make.cjs), `masonry`), and its drawn scenes are test fixtures.
- **Y9. Rows (F5).** Each piece has an `aspect` (width over height). Pieces fill a row in order at `rowHeight`; the row closes with the piece that brings its width to the frame's inside width or past it. Every row, the last one too, is then scaled so that it fills the inside width exactly, which changes its height. A single leftover piece fills the width by itself. Adding a piece at the end changes only the last row. Rows size every piece from its `aspect` alone (F6): `fit` and `span` are not used.
- **Y10. Grid** is added in Step 8c by rule Z4 (F10). Until then `arrange` refuses it.
- **Y11. A tilted item (F1).** `fitTilted(size, angle, slotWidth)` gives the scale at which the box around the tilted item is exactly `slotWidth` wide, and that box. The item keeps its angle; its place is the box.
- **Y12. Where a drop lands** (in a masonry frame showing all its columns, M8 replaces this). `dropAt(frame, settings, placed, point)` gives the place in the order for something dropped at `point`: before the place that holds the point when the point is in its first half (the upper half in column and masonry, the left half in rows and grid), after it otherwise; when no place holds the point, by the place whose rectangle is nearest and the same halves; `0` in an empty frame.
- **Y13. The frame's reach.** `reachOf(frame, placed)` is the frame's rectangle with its bottom moved down to the lowest bottom among the places plus `LAYOUT_PAD`, when that is lower (in masonry the lowest place need not be the last one). Joining and leaving are judged against the reach (decision 2).
- **Y14. Arranging twice changes nothing.** `arrange` of its own result, with the same `fit`, gives the same rectangles to the last bit, so undo, redo and loading never drift.
- **Y15. A side handle's span (F7).** `spanFromWidth(columnWidth, draggedWidth)` is 2 when the dragged width is more than one and a half columns, else 1 (exactly one and a half is 1).

### Remembered columns and narrow frames (F11 to F14, settled 10 December 2026 after the reviews of Step 8a)

These rules replace what Y6, Y8, Y12 and Y13 above say about the frame's edges, masonry's columns, where a drop lands and the reach. Where they differ, these win.

- **M1. The frame is given by its stored left, top, width and height.** Every decision the arrangement makes uses the width only; positions are the frame's left and top plus an offset. Moving a frame therefore changes no size and no choice of row or column.
- **M2. How many columns show (F12).** `LAYOUT_MIN_SLOT` is 120, about the width at which a note still holds a few words to a line. A masonry or grid frame shows `min(columns, as many slots of that width as fit its inside)`, at least one. A column is the inside width shared among the columns shown. Only a frame narrower than one slot has contents past its right edge; that holds for Column and Rows too.
- **M3. An item in a masonry frame remembers its column (F11):** `column`, a whole number from 0, stored on an image or text as `span` is. Only masonry reads it. It stays when the frame is switched to another layout, and is removed when layout is turned off or the item leaves the frame.
- **M4. Masonry, when all its columns show.** Items are taken in order. One with a column the frame has goes to that column, under what is there. One with `span: 2` covers its column and the one to its right, or the one to its left when it is in the last column, under both. One with no column, or a column the frame does not have, is dealt: it goes to the shortest column, the leftmost when equal (for `span: 2`, the pair whose taller side is lowest). The arrangement reports the column each item took, and the editor stores it with that step, so an item is dealt once.
- **M5. Masonry, while the frame is too narrow to show all its columns (F14).** Every item is dealt in order, whatever column it remembers, and nothing is stored: widen the frame and each item is back in its column.
- **M6. Changing the number.** Raised: nothing changes column; the new column is empty (F13). Lowered: every item's column is forgotten and all are dealt again in order (F14). Forgotten means removed from what is stored, also when the frame is at that moment too narrow for the arrangement to report new ones. One undo step either way.
- **M7. Turning masonry on from Freeform** deals the items in reading order (Y16); none has a column, because turning layout off removed them (M3) and in Freeform a card may have been moved anywhere since. Switching to masonry from Column, Rows or Grid keeps the columns the items remember.
- **M8. Where a drop lands (F11).** In masonry with all columns showing: the column under the pointer, the nearest when the pointer is in a gap or outside; in that column, before the first item whose middle is below the pointer, counting a two-column item for both its columns; after the last when there is none. The dropped item remembers that column. In Column, Rows and Grid, and in masonry while it is too narrow, the built rule stands: before or after the item pointed at, by its half (Y12), with no column.
- **M9. Items that arrive without a place** (pasted in, added by an agent, already there when masonry is turned on) are dealt (M4). A duplicate keeps its original's column and comes straight after it, so it sits directly under it.
- **M10. Deleting an item or dragging it out** closes up its own column. Other columns move only where a two-column item links them.
- **M11. The reach** (Y13) also goes right to the rightmost item plus `LAYOUT_PAD` when that is past the frame's right edge, so an item sticking out of a frame narrower than one slot still belongs to it.
- **M12. An item's shape always comes from what is stored for it** (an image's source size and crop, a text's own width and height), never from where the frame last put it. Otherwise a Rows frame could regroup when a board is reopened (found by both reviews of Step 8a).
- **M13. Agents read a masonry frame by position,** as they read a freeform frame, because the stored order no longer says where things sit. This replaces Y33 for masonry; Column, Rows and Grid are read in stored order.

### Where a card lands (L1 to L3, answered by the owner on 10 December 2026 after the second reviews of Step 8a)

Drawn in [agent-canvas-layout-landing-questions/make.cjs](agent-canvas-layout-landing-questions/make.cjs). These replace what M8, Y12 and Y36 say about a card dragged within its frame and about a two-column card. Where they differ, these win.

- **L1. A drop is judged against the frame as it stood when the drag began.** `dropAt` is given that arrangement, the dragged cards included, and the ids of the dragged cards. While the pointer is inside the place a dragged card had, that card goes back where it was (several dragged together go to that place, in their order). Otherwise the place is found among the other cards, measured where they stood, by M8 or the halves rule (Y12); the dragged cards are not counted. So a card moves only when the pointer passes the middle (or half) of another card. The `index` returned counts the other cards only. Joining and leaving are judged against the reach of that same arrangement. This replaces Y36's "arranged without the dragged items".
- **L2. A two-column card dropped in masonry looks at both its columns (the owner chose A).** It applies when one card with `span: 2` is dropped in a masonry frame showing all its columns. The card covers the pointed column and the one to its right, or the one to its left when the pointed column is the last, and remembers the left of the two. A card of either column is *above* when its middle is at or above the pointer and *below* otherwise; a two-column card there is counted once. The dropped card lands under every above card and over every below card. Its `index` is right before the first below card, or after the last above card when none is below, or at the end when both columns are empty. Where the stored order cannot say that with one position, because a below card is stored before an above card of the other column, `dropAt` also returns `order`, the ids of the other cards in a new stored order: each below card that stood before the last above card moves to just after the dropped card's place, and with it every card stored after it, up to that place, that shares a column with a moved card; the moved cards keep their order among themselves. Any two cards that share a column keep their order, so arranging `order` without the dropped card gives every card the place it had. `order` is absent when nothing needs moving, and `index` always counts in the order returned. Several cards dropped together land by the pointed column alone (M8), whatever their spans.
- **L3. The + on Columns stops at what fits (the owner chose A).** The button is off while one more column would not show: `shownColumns(width, columns + 1) < columns + 1`. Nothing changes in the engine. A frame narrowed after its number was set still follows M5.
- **L4. A wide photo takes the two columns nearest its own middle (the owner chose A on 10 December 2026: a small movement should not move the picture).** As first built (L2), the column under the pointer was the left of the two, so a two-column photo held by its right half landed one column to the right of where its outline was shown, even when let go a few pixels from where it was (third reviews, commit 77148dd3). Now `Dragged` carries `middle`, the x of the middle of the dragged photo as it is shown when let go, in board coordinates. The photo takes the pair of neighbouring columns whose shared gap is nearest that middle, the leftmost pair on a tie, and remembers the left of the two. Above and below are still judged by the pointer (L2). The photo goes back to its own place (L1) only while the pointer is inside that place and the pair nearest its middle is still its own pair; once its middle is nearer another pair it moves there, even with the pointer still over its old place. This last sentence was added after the fourth reviews (commit 6cfb6af7): as first built, the own-place check came first whatever the middle said, so a wide photo held by its left half and dragged one column to the right went back where it was. Without `middle` the pointed column is used as before. Drawn in [agent-canvas-layout-wide-questions/make.cjs](agent-canvas-layout-wide-questions/make.cjs). Not chosen: no two-column photos in masonry; leaving it. Dismissed from the same reviews as rare: no test catches a break in which the exact edge of a card's own place, or a card whose middle is exactly at the pointer, is judged the other way.

Dismissed as rare, to record under Known limits at the end of the slice: a two-column photo takes its two columns again as soon as two show, so a masonry frame taken down to one column and back up to two can start its second column partly covered; a drop exactly on the middle of a gap or a card can go either way; several cards dragged together that include a two-column one land by the pointed column only; a two-column card lands under the taller of the above cards of its two columns, which can leave a gap over it in the other column.

For the engine round that builds L1 and L2: a test that Column and Rows give the same places with and without remembered columns (a break that made Column read them went unnoticed).

### Turning layout on and off (Step 8b; spec rule 58)

- **Y16. On.** The frame's contents are put in the reading order of where they sit now (`readingOrderOf`, the order the reading tools already use), restacked into that order within the stack places they already hold, and arranged. One undo step. Nothing outside the frame moves.
- **Y17. Off.** The field is removed and nothing moves. One undo step. Sizes, tilts and spans stay as they are.
- **Y18. From one layout to another.** The order is kept and the contents are arranged again. One undo step.
- **Y19. The control** is in the frame's panel: Freeform, Column, Masonry, Rows (and Grid from Step 8c). It follows every guard a frame command has: nothing before the board has loaded, on a read-only board, on a locked frame, mid-gesture or mid-crop, and it finishes a text edit first.

### Staying arranged (Step 8b; spec rules 57, 59, 60, F2, F3)

- **Y20. One mechanism.** Every undo step is recorded already arranged: `commit` arranges each layout frame before it takes its snapshot. No command or gesture arranges by itself. By Y14 this costs nothing when nothing changed.
- **Y21. What `fit` does in the editor.** A text is wrapped to the slot's width, at its own letter size, and its height is measured as cards are measured today (F2); a text with a fixed height keeps that height. An image is scaled to the slot's width. An image with a caption is scaled so that the two together are the slot's width, and they take one place (spec rule 60). A tilted item goes through Y11.
- **Y22. While a text is edited,** a card that grows moves the ones after it at the points where cards are measured today, without a history step; the step recorded when the edit ends holds them.
- **Y23. Joining (spec rule 59).** When a drag settles and the existing rule makes a layout frame the owner (judged against the reach, Y13), the item takes the place `dropAt` gives for the pointer, and in masonry the column it names (M8). Several items dropped together keep their order and go in at that place. A frame moved over loose items still picks nothing up.
- **Y24. New things.** A text made by clicking in the frame, a paste, a dropped or imported file, each joins at the place `dropAt` gives for where it would have gone; in masonry one that arrives without a place is dealt to the shortest column (M9). A duplicate goes straight after its source and keeps its column.
- **Y25. Leaving.** An item dragged so that its centre is outside the reach leaves by the existing rule. It keeps the size and tilt the frame gave it (F2), loses its `span`, and the rest close up in the same step.
- **Y26. Reordering.** A drag that ends inside the same frame moves the item to the place `dropAt` gives, and in masonry to the column it names. One undo step. A drop after which every card stands where it stood and remembers the column it remembered changes nothing: the stored order is kept as it was and no undo step is made (the fourth reviews of Step 8a found that a nudged two-column photo could come back at another position in the stored order without any card moving).
- **Y27. Resizing the frame.** The height is the one you set (F3). A change of width arranges the contents again in the same step. A layout frame never releases a member because the member's centre is outside it.
- **Y28. Deleting a member** closes the rest up in the same step. Deleting the frame leaves its contents where they are, loose, as today.
- **Y29. Handles (F7 and section 9.1).** A member of a column or rows frame shows no size handles. A member of a masonry or grid frame shows its two side handles only; dragging one sets `span` by Y15 when the drag settles. The turn handle stays on every member, and a turned member is arranged again when the turn settles (Y11).
- **Y30. A selection of several things** that holds a layout member can be moved; scaling it leaves the layout members at the sizes the frame gives them.
- **Y31. Loading.** A layout frame is arranged when the board opens, with no history step and without marking the board changed (decision 3). A late font load arranges again under the conditions cards are laid out again today.
- **Y32. Esc, a lost window, the board going read-only** during any of these gestures put everything back, as `cancelGesture` does today. Undo and redo restore snapshots and arrange nothing.
- **Y33. Reading (decision 6).** `readingItems` reads a layout frame's cards in stored order.

### Settled by the tests of Step 8b (10 December 2026)

Writing the tests of Y16 to Y33 first turned up five places where the rules above said nothing or disagreed. Each is small and was reported to the owner.

- **Y41. The Columns control shows the number you set (F12),** also while the frame is too narrow to show that many. The − lowers from that number, by M6; the + is off by L3. The hand-off line of Step 8a said the display came from `shownColumns`, which would have shown 2 on a frame set to 4 and contradicted F12's "the number you set stays"; that line is corrected.
- **Y42. A text started inside a layout frame joins it.** When the Text tool's press lands inside the reach of a layout frame, and that frame is the front-most frame under the press, the new text belongs to it and takes the place `dropAt` gives for the press, whatever the middle of its first box would have said. It stays a member when its first edit ends (decision 2). In a freeform frame the existing rule, and its open question about a new text's wide box, are unchanged. This is Y24's "a text made by clicking in the frame", made exact: in a narrow masonry frame the middle of a new text's 240-wide box can lie outside the frame it was clicked in.
- **Y43. Something that arrives at a point lands at that point.** A text made by a press, a file dropped at a place and a paste at the pointer each go through `dropAt` with that point, and in masonry remember the column it names. Only what arrives without a point (added by an agent, pasted with no pointer over the board, already there when masonry is turned on) is dealt (M9). This is how Y24 reads; the tests hold it.
- **Y44. A loose item carries neither `span` nor `column`.** Both are removed in the step in which an item stops belonging to a frame: dragged out (Y25), its frame deleted (Y28), pasted outside every frame. An item that goes from one frame straight into another loses both and takes the column its new frame gives it (Y23). Inside a frame nothing changes: turning layout off keeps `span` and removes `column` (Y17, M3), and a duplicate, alone or with its frame, keeps both (M9).
- **Y45. An empty copy keeps the layout.** Duplicate empty copies the frame's `layout` and `columns` with its width and height (and the row size once Step 8d adds it), so the empty copy of a masonry frame is a masonry frame with the same number of columns. The README's sentence about reusing a frame's layout then means what it says.

Left to the implementer of Step 8b, as tests beside the code: the guards of Y19 that no person can reach through the panel (a layout change called while a gesture is unsettled), at the editor's method; the second sentence of Y31 (a font that loads late arranges again); and Y41, Y44 and Y45, which the tests written first do not hold.

### After the first reviews of Step 8b (commit 06f0dcbd, 11 December 2026)

One reviewer built a moodboard in a real browser and used it; the other read the code and proved each point in a browser. Neither found lost work, a crash or a board that could not be saved or opened. Opening a board wrote nothing; Esc, a lost window and a board going read-only in the middle of a drag put everything back; 20 masonry frames of 50 photos cost about 10 ms an edit. Fixed in the round that follows, each a rule above that was not kept:

- **A text made at a point lands at that point (Y24, Y42, Y43).** Clicked into the gap between two cards, a new note went to the bottom of the column (both reviewers).
- **Every decision about which frame a thing belongs to judges a layout frame by its reach (Y13, Y25, decision 2).** Crop and Fit image on a photo below the frame's bottom edge dropped it from the frame.
- **Arranging twice changes nothing, tilted text included (Y14).** A tilted paper note changed size by a few hundredths on unrelated edits and on reload, 8 of 70 tried.
- **Y46. A picture with a caption beside it: both are narrowed by the same share** until picture, gap and caption together are the slot's width (Y21 made exact; both reviewers). As first built the caption kept its width and lay over the next column.
- **A note changed in its file while the board is open leaves its frame arranged (Y20),** on screen and in what is saved.
- **Scaling a selection that holds a layout member leaves that member's letter size, fixed height and shape alone (Y30, Y21).**

**L5. In a layout frame a text card is exactly as wide as its place, and a word too long for a line is cut at the edge (the owner chose A on 11 December 2026: "user could just make the font size smaller").** As first built, a card was never narrower than its longest word, so in a narrow column it lay over the next one. Drawn in [agent-canvas-layout-longword-questions/make.cjs](agent-canvas-layout-longword-questions/make.cjs). Not chosen: the card taking two columns, smaller letters, leaving it.

1. A text card that belongs to a frame that keeps it arranged wraps as a drawn text box already does (Expected behaviour: drawn boxes wrap at spaces and split overlong words): at spaces where it can, and a word that is longer than a whole line is split where the line ends, without a hyphen. Its least width is its widest single character, not its longest word.
2. The same holds for the caption of a picture in such a frame (Y21, Y46).
3. It holds wherever the card is measured, drawn, typed into, pressed and pictured: on the canvas, in the frame's preview and in the pictures agents ask for. So the height the frame gives the next card is the height you see.
4. Nothing is stored for it. When the card leaves the frame, the frame is deleted or layout is turned off, the card follows its own rule again: a card made by a click is drawn as wide as its longest word when that is wider than its stored width, as any such card is today, and a drawn box goes on splitting. Its record does not change (Y17).
5. A code block already wraps anywhere and is unchanged.

Known limit: a place narrower than the card's widest single character still shows the card wider than its place.

Dismissed as rare, to record under Known limits at the end of the slice: a text box drawn with the Text tool by dragging up and left out of a frame ends loose; a board that arrives with `span` or `column` on a loose image makes an undo step on a nudge that moves nothing; a stored column number far beyond the number of columns is kept.

### The fix round of Step 8b (11 December 2026)

The seven points above are built. What the implementer settled while building them, each small:

- **A tilted note counts as fitting its column** when the box around it is between 3% narrower and 0.5% wider than the column. Measured again after its letters are resized, a card is never exactly the size asked for; inside that band it is left alone, which is what makes arranging twice change nothing (Y14). It is resized and measured at most six times; if no size lands in the band it keeps the size it had. Known limit: a tilted note can be up to 3% narrower than its column.
- **A picture and side caption that already fill their place** to within a thousandth keep the caption's width (Y46).
- **A card scaled as part of a selection goes back to exactly what it was,** place included, and its frame places it again (Y30).
- **Typing into a new text makes one undo step.** While the new text is still empty it is not on the board, so a step recorded meanwhile is arranged without it.
- **The text being typed into is never moved in the page** when cards are put in order around it; the others move. Moving it took the keyboard away.
- **Proposals (A19, ahead of Step 7e):** a proposed resize of a card in a layout frame leaves it in its frame; a proposed move is judged by the frame's reach; a proposed resize of a layout frame lets go of nothing.
- **A card that leaves a layout frame** is drawn as wide as its longest word again and its stored width is not changed (L5). If it is then edited loose, the wider width is stored, as for any card made by a click.
- **A code block in a card of a layout frame** handles spaces at the end of a line as a code block in a drawn box does. A line that breaks exactly at its spaces can wrap slightly differently from the same card outside the frame.

Every decision of who owns a card now judges a layout frame by its reach: crop, Fit image, the end of a new text's first edit, the highlight while dragging, the highlight while a file is dragged over, and proposals. A drag, a scale and Align already did.

### After the second reviews of Step 8b (commit e4852d8a, 11 December 2026)

**Step 8b is not done.** Both reviews confirmed what the fix round set out to fix: a photo cropped or fitted below the frame's drawn edge keeps its frame, a tilted note no longer creeps, a picture and its side caption share their place's width, a long word is cut at the column's edge wherever the card is drawn, typed into and pictured, and scaling a mixed selection leaves a member alone. Each of the five breaks named in the brief failed a test. A commit on a board of 400 texts in 20 masonry frames took 1.9 ms against 1.7 ms before.

Three areas were flagged above low for the second review in a row. By the rule for an area flagged twice, nothing more is fixed in them until the owner chooses between simplifying, cutting and fixing again; the options are drawn in [agent-canvas-layout-8b-questions/make.cjs](agent-canvas-layout-8b-questions/make.cjs). Step 8c builds on 8b and waits for that answer.

1. **A new text started inside a layout frame.** First review: it landed at the bottom of the frame. This review: it lands where clicked, but when some unrelated card lies between the frame's cards in the stacking order (any card made after them does), clicking between two cards and typing nothing changes the stacking order and leaves an undo step, and typing then takes two steps. Undoing the typing back to nothing and waiting for a save stores the cards with the room for the empty text still open.
2. **A note whose words change in its file.** First review: the note grew over the card below and that was saved. This review: the frame is arranged when the words arrive, but an Undo of an earlier step afterwards puts the cards back where they stood for the old words, about 300 units of overlap, on screen and in the save; Redo or any edit puts it right. The same when the note is open for typing as the file changes.
3. **A picture with a caption snapped to a place along its edge.** First review: a caption beside a picture covered the next column. This review: a side caption with no stored place is right, but a caption snapped off-centre above or below makes the pair wider than its place (225 in a place of 140), and one snapped beside the picture that grows taller than it lies over the card above.

The choices in each area, for the owner. The first and third are drawn; the second has nothing to draw that the sentence does not say.

1. A new text started inside a layout frame.
   - Simpler: the new text floats where you pressed, over the cards, and joins the frame's order at that place when you finish typing. Nothing moves while you type; an empty one leaves no trace because it was never in the order. Adds one fix round; removes the code that makes room for a blank text.
   - Cut: a new text started in a layout frame goes to the end of the frame, as it did before the fix round; you drag it to where you want it. Adds a small round; removes the same code.
   - Fix again: keep making room where you pressed, and keep the blank text out of the stacking order, the undo steps and the save until it has a character. Adds a round in the code flagged twice.
2. A note whose words change in its file.
   - Simpler: after any Undo or Redo, layout frames are arranged again on screen with no step of their own, as they are when a board opens. This replaces Y32 ("Undo and Redo arrange nothing") with "Undo and Redo put back the order; places always follow from the order and the words as they are now". A person sees no overlap after Undo, and Undo of a pure drag inside a layout frame still puts the card back, because the order is what Undo restores. One fix round.
   - Cut: a note changed from outside is not arranged for until the next edit in its frame. The overlap the first review found comes back until you touch the frame; nothing is saved until then. A small round.
   - Fix again: after an Undo, arrange only the frames holding a note whose file changed since the step undone to. A round, and a new remembered state (which notes changed since which step).
3. A picture with a caption snapped to a place along its edge.
   - Simpler: inside a layout frame a caption sits square to its picture (centred below, above or beside, by the side it is on); the snapped place is kept and comes back when the picture leaves the frame or the frame goes back to Freeform. One fix round.
   - Cut: leave it; a caption snapped off-centre can stick out of its place in a layout frame, recorded as a known limit. No round.
   - Fix again: measure the pair as one box, caption offset included, and fit that box to the place. A round in the fitting code flagged twice.

Fixed once, as a rare fault that loses saved words (the one exception to leaving rare faults): **cancelling a drag just after a note's file changed.** Hold a drag, let another card's note file change from outside, and press Esc: the note goes back to its old words on screen, and the next save of that note writes the old words over the file. It was there before layout frames (the commit before the fix round does the same). Cancelling a drag must put back positions only; a note's words follow its file, as they do through Undo.

As built (11 December 2026), with a second way into the same fault that the reviews of Slice 7's Step 7c found: with two cards showing one note, typing in one and then accepting a proposal, or pressing Esc on a drag held while the save answered, put the old words back on both cards and over the file. Two rules:

- **N1. Cancelling a gesture puts back places and sizes only.** A note's words changed outside, or its file renamed outside, also go into the scene an open gesture or crop began from, which is what saves store while it is open and what cancelling puts back.
- **N2. After one card's edit of a note is saved, the note's other cards carry the saved words in every kept scene in which the edited card carries them** (history steps, and the scene an open gesture or crop began from). Scenes in which the edited card carries older words are left alone, so Undo of the edit takes every card of the note back together and Redo brings them forward together.

Left alone on purpose: a note card in a layout frame that grows during a gesture that is then cancelled has the right words, and the cards below it may sit where they were before it grew. That is the second of the three areas above.

**After the reviews of that fix (commit b7c33e71; Sol and Astra, 11 December 2026): a fourth area for the owner.** N1 held in every case tried: a note's file changed or renamed from outside during a held drag, a held scale and an open crop, cancelled by Esc, a lost window, a lost release and going read-only. N2 held for what it was built for: an accepted proposal, Esc on a drag held while the save answered, Undo and Redo, a card in a layout frame and one outside. But keeping several cards of one note in step on one board was flagged above low again, the second time in code the fix added, so nothing more is fixed there until the owner chooses:

- *Going from one card of a note straight into another* (both reviewers' setup, Astra's finding). Type in card A, then double-click card B of the same note and type nothing. B opened before A's save answered, so it was skipped when the answer came, still holds the old words, and they are saved as if typed: the file and both cards go back. It needs no special timing, was there before the fix, and one Undo brings A's words back.
- *Finishing an edit in B before A's save has answered* (both reviewers, by holding the answer). A's answer puts A's words on every card, and N2 then writes them into the undo steps over B's finished edit: B's words are gone from the cards, the file and the history. Before the fix, Redo could bring them back for a moment. On this computer a save answers in a few thousandths of a second, so it needs a slow disk or a very fast hand.

The choices:

- Simpler: the other cards of a note take the words at the moment an edit of one of them ends, in the same undo step, not when the file's save answers. Every undo step then has the same words on every card of a note; the save has nothing to hand round afterwards, and the code that does so (and N2's rule about which steps to rewrite) is removed. A person sees the other cards change when they leave the text, not half a second into a pause while typing. One fix round.
- Cut: one card of a note on a board. **Add note…** on a note the board already shows goes to its card; **Choose file…** does not offer a note the board already shows. A person can no longer show the same note twice on one board (a note on several boards is untouched). One round, mostly in the two pickers.
- Fix again: keep handing the words round when the save answers; an answer merges into a card that is open for typing the way a change from outside does, and leaves alone a card whose words differ from the file as it was before that save. One round, with two more rules in the code flagged twice.

A test to add whichever is chosen: both cards looked at straight after Undo. Rewriting every undo step instead of only those N2 names passed every test, because the test waits for a save that puts the cards right again.

On the first whole run of the browser tests with this fix, two tests failed that have no note in them: one whose own Yuriful could not start because several test servers were rebuilding the shared dependency cache in `.vite/vault` at once, and `e2e/vault.spec.ts:455` on a time limit. The second whole run passed in full (1,400), and the vault test passed fifteen times over alone and in mixes; taken as load on the computer, not as a fault of the fix.

Dismissed as rare, for Known limits:

- Typing several more lines into a tilted note in Masonry: the box around a tilted note grows wider as it grows taller, so the next column's photo can lie over part of the text until you finish typing, when the note is fitted again. Not chosen: drawing the card being typed into above its neighbours.
- Turning a selection that holds a card of a layout frame and a loose thing: when the turn carries the card's middle out of the frame's reach, the card leaves the frame.
- Scaling such a selection far enough shows the frame as losing its card, and the card stays. A note at the largest letter size in the selection stops the loose things from growing.
- A wide picture with a narrow side caption in a place about as narrow as places go: the picture's size settles over three more edits, each an undo step.
- A card with a word longer than its column, in a frame switched back to Freeform: the height stored for readers stays the tall one until that text next changes.
- A card dragged out of a layout frame keeps its stored width until the board is reopened; the next save after that stores the width of its longest word, as for any card made by a click.
- A loose photo lying over a layout frame's reach joins that frame when it is cropped or fitted, as it would join an ordinary frame it lies over.

Not from this step: `e2e/links.spec.ts:132` fails about one run in thirty with a Shift+ArrowRight selection that collapses. It failed 2 of 72 runs on the commit before the fix round and 1 of 96 on this one.

### The owner's answer: the simpler way in all four areas (11 December 2026)

Asked which of simpler, cut and fix again in each of the four areas above, the owner answered "Go with the simpler option for all 4". The rules below make each exact. Where one replaces an earlier rule it says so; the earlier rule's text above is left as the record of what was built first. The three layout areas are one fix round of Step 8b; the notes are a fix round of their own, after it, because both edit `src/editor/Editor.ts`.

#### Y47. A text started inside a layout frame joins it when its first edit ends

Replaces the timing in Y42 and Y43 for a new text (which frame and which place are unchanged), and the fix round's "while the new text is still empty it is not on the board, so a step recorded meanwhile is arranged without it".

1. A press of the Text tool inside the reach of a layout frame that is the front-most frame under the press starts a new text at the point pressed, exactly as a press on the open canvas does: the same box, the same width, drawn over the cards.
2. Until its first edit ends it belongs to no frame. It is not in the frame's order, no card moves or changes size for it whatever is typed, and Y22 does not apply to it.
3. When its first edit ends with words in it, it joins that frame at the place `dropAt` gives for the point pressed (in masonry the column it names), takes the size the frame gives it (Y21, L5), and the other cards make room. All of that is one undo step, and the only one the new text makes: Undo takes the text away and closes the room, Redo brings both back.
4. When its first edit ends with nothing in it (a click elsewhere, Esc, another tool), nothing has changed: no card, no undo step, the same stacking order, the same saved board, and the board is not marked as changed.
5. The frame is the one the press chose, also when the box of the text, grown by typing, has its middle outside that frame's reach. If that frame is no longer a layout frame on the board when the edit ends, the text is owned as any new text is.
6. What a save made during the first edit stores is what it stores for a new text started on the open canvas.
7. Nothing else changes: a text started in a freeform frame or outside every frame, and a later edit of a text that is already a member (Y22).

The code that kept an empty member out of arranging is removed, not kept beside this.

#### Y48. After Undo, Redo and a cancelled gesture, layout frames are arranged again

Replaces the last sentence of Y32 ("Undo and redo restore snapshots and arrange nothing"). The owner was told this replaces a settled rule when the choice was put.

1. Undo and Redo put back the board of the step they go to: which cards there are, the order of each layout frame's cards, their columns and spans, and everything outside layout frames exactly as recorded.
2. Then every layout frame is arranged, as when a board opens (Y31): no undo step of its own, and the steps that can be redone are kept.
3. Because every step is recorded arranged (Y20) and arranging twice changes nothing (Y14), this moves nothing unless something that is not in the history changed since the step was recorded: a note's words, which follow its file (N1), or a font that has loaded since. So Undo of a drag, a reorder, a join, a leave, a frame resize or a change of layout puts back exactly what was there.
4. What is then on screen is what is saved and what the next step starts from.
5. The same after Esc, a lost window or the board going read-only cancels a gesture: everything is put back (the first sentence of Y32 stands), then layout frames are arranged the same way. This closes the case left alone under N1, a note that grew during a gesture that was then cancelled.

#### Y49. In a layout frame a caption sits square to its picture

1. While its picture belongs to a layout frame, a caption is placed as a caption with no snapped place is: under or over the picture it is the picture's width and lines up with it; beside the picture it starts level with the picture's top. `captionSide` still says which side.
2. `captionPosition` stays in the record untouched and is not used while the picture is in a layout frame: not in measuring (Y21, Y46), arranging, drawing, pressing, the frame's preview or the pictures an agent asks for.
3. Picture and caption take one place, never wider than it (Y21, Y46). A caption beside a picture that is taller than the picture makes the place as tall as the caption: the next card starts below the taller of the two, and nothing of the pair lies over the card above.
4. When the picture stops belonging to a layout frame (dragged out, Y25; its frame deleted, Y28; layout turned off, Y17), the caption goes back to its snapped place in the same step. This is the one thing that moves when layout is turned off (Y17 otherwise stands).
5. Dragging a caption in a layout frame still chooses its side. The place along the edge where it is dropped is stored as it is today and used when the picture leaves.
6. Arranging twice changes nothing, captions included (Y14).

#### Y47 to Y49 as built (11 December 2026)

Built with the tests of each point written first and seen to fail. What building them settled:

- **Add text, and a Text-tool press just outside a layout frame whose box lands inside it, follow Y47 too** (the owner, asked on 11 December 2026: "Discard the old behavior yes"). Both used to join at once as an empty card. Now the text lies over the cards and joins when its first edit ends with words: Add text after the frame's other cards, the press at the place nearest where it was pressed. No empty card is ever a member of a layout frame before its first edit ends.
- **Y47 point 4, "not marked as changed", is about an edit in which nothing was typed.** Words typed and then undone inside the edit were saved while they were there, as on the open canvas (point 6); the next save stores the board as it was before.
- **L5 point 3 does not hold for a new text during its first edit:** it is drawn as on the open canvas until it joins (Y47 point 1), and a long word is cut at the column's edge from the moment it joins. A card that is already a member is cut while typed into, as before.
- **A cancelled gesture marks the board changed only when arranging afterwards moved something** (Y48 point 5), so that the save matches the screen after a note grew during the gesture.
- **A caption that leaves a layout frame keeps the width the frame gave it** (as a card keeps its size, Y25). Centred on a snapped place near an end of its picture's edge it can reach past that end, as a snapped caption can anywhere.
- Y49 point 4 needed the caption placed again when its picture goes into or out of a layout frame: turning layout off changes no record of the pair, so nothing else would have moved it.

Not tested on their own: Y49 point 2 for the frame's preview and an agent's pictures (both draw from the stored places, which the browser tests check), and Y49 point 5 (dragging a caption to another side inside a layout frame), tried by hand only.

#### After the first reviews of Y47 to Y49 (commit d1f57d24, 11 December 2026)

Sol (`gpt-6.2-sol`) built a moodboard in a folder and used it; Astra (`gpt-6.2-astra`) read the code and proved each point in a browser. Neither found lost work, a crash or a board that could not be saved or opened, and each of the six breaks made on purpose failed a test for both. The coordinator set the priorities.

What held: a new text between cards, under the last, in an empty column, at the frame's edge and just outside it, in both layouts, with nothing moving while it is typed; every way of leaving it empty changing nothing; a save and a reload in the middle of typing; Undo and Redo of a reorder, a join, a leave, a frame resize and a layout change giving back the board to a tenth of a pixel, on screen, in the save and in a second tab; a note grown and shrunk in its file with Undo, Redo and a new branch, the gap of 12 kept throughout and the redo steps kept until a new edit; a held drag, scale and turn of a member, a loose card and the frame, cancelled by Esc, a lost window and read-only, fifteen combinations; captions square on all four sides in both layouts, tilted and cropped pictures included, a side caption taller than its picture, and all twenty-four combinations of layout, side and way of leaving bringing the snapped place back and Undo bringing the caption square.

To fix, each a rule made exact:

- **Y47.8. The press that ends a new text's first edit goes to what was under the pointer when it was made** (Sol). Clicking the card below a new text to leave it joined the text, which pushed that card down and took its place under the pointer; the click then landed on the new card and opened it for typing again. The card pressed is selected, wherever joining moved it, and a press on nothing selects nothing, also when joining put a card under the pointer. No drag starts from that press when what was pressed has moved from under it. The new card is neither selected nor opened by it.
- **Y47.9. Nothing done during a new text's first edit makes an undo step of its own** (Astra). Changing the font size of a new text while typing it made a step that held the text loose over the cards: finishing made a second, and the first Undo left the text lying loose where it was typed. A change of size or format made during the first edit is part of the one step the new text makes (Y47 point 3).
- **Y49.7. While a caption is dragged to a picture in a layout frame, the dashed outline is drawn square to the picture on the side it would take** (Sol). It was drawn at the place along the edge, across the next column, and the caption then landed square. Y49 point 2 says the snapped place is not used in drawing; the outline is drawing.

The first two are in the area of a new text in a layout frame, which two reviews in a row had flagged before the owner chose the simpler design. This was the first review of that design, so they are fixed once; if the next review flags that area above low again, it goes back to the owner. The third is in the caption area, the same.

Not from this commit, for Step 7e: a proposed move of a picture into a layout frame is outlined at its present size where the pointer rule puts it, and Accept arranges it at the frame's size somewhere else (both reviewers; the same on the commit before). A19 is that step's work.

Dismissed as rare, for Known limits at the end of the slice where worth a sentence:

- A board saved before this commit with a snapped caption in a layout frame opens with the caption widened and not moved, over the next column, until Freeform is chosen and the layout chosen again (both reviewers). Only boards saved by the builds of the two days before; no such board matters yet.
- A note whose file grows while a new frame, a text box or a wire is half drawn and then cancelled lies over the card below until the next edit or a reload (both reviewers). Y48 point 5 is kept for a cancelled drag, scale and turn.
- A new text opened and left empty while another note's file grew in the meantime leaves an undo step that changes nothing (Sol).

#### Y47.8, Y47.9 and Y49.7 as built (11 December 2026)

Built with a test of each written first and seen to fail on the commit before (the click on the card below opened the new card again; Font size made a second step; the outline lay at the place along the edge in Column and Masonry).

- **Y47.8.** Before the edit ends, the editor notes what the press landed on. After the join, if that thing has moved from under the pointer it is selected and the press goes no further, so nothing is dragged. Otherwise the press goes on as before, and whatever joining put in front of what was pressed, or under a press on nothing, takes no part in that one press.
- **Y47.9.** One place: the editor's `commit`, which every undo step passes, records nothing while a new text's first edit in a layout frame is open. It saves the board, as typing does, and what was changed is part of the one step in which the text joins.
- **Y49.7.** Next to a picture in a layout frame the outline is placed as a caption with no snapped place is. The place along the edge is still stored on release (Y49 point 5); outside layout frames the outline is as before.

What building them settled, each small:

- **Y47.8 is about the press that ends a new text's first edit in a layout frame only** (Add text included). The press that ends a later edit of a card already in the frame goes on as before, also when ending that edit moved cards.
- **Shift held on a card that joining moved selects that card alone,** so the new text is never selected by that press.
- **Y47.9 holds back every step during that first edit,** not Font size alone. Font size in the panel is the only command that records one today; the rule tests run eleven commands so that one added later is caught.
- **On the open canvas and in a freeform frame nothing changes:** type, change the size, type more, Esc is still two undo steps there (README, "Undo after you leave"). Two tests pin it.
- **Over or under a picture the outline has the picture's width and the dragged text's present height.** It is not wrapped again at that width, so a long caption dropped under a wide picture can land shorter than its outline.

#### After the re-reviews of Y47.8, Y47.9 and Y49.7 (commit 65f26f9f, 11 December 2026): the layout fix rounds of Step 8b are done

Sol (`gpt-6.2-sol`) used a Column, a Masonry and a freeform frame in a folder as a person would; Astra (`gpt-6.2-astra`) read the changed code and proved each case in a browser. Neither found lost work, a crash or a board that could not be saved or opened. The coordinator set the priorities, and the owner judged the first of the three below. Nothing is above low, so reviewing of these rounds stops here.

What held: a single press that leaves a new text on the card pushed down, the card above, another column's card, a photo, a caption, the frame's label and edge, a loose card, the open canvas and a locked card, with and without Shift and Alt, pressed and dragged, with each tool chosen, the middle button and a hidden handle; the same after a text left empty; a later edit of a card already in the frame and a new text outside layout frames compared with the commit before in 42 cases with no difference. Eleven commands, a paste, an image dropped, a second tab's save, a note's file changed from outside and an accepted proposal during a new text's first edit: one undo step with words, none without, and what happened meanwhile kept once. The caption outline on the right side and square in 96 and 36 placements, the place along the edge stored, and unchanged outside layout frames.

Kept as they are, each an open question for the owner if use shows it matters:

- **A click on empty frame background that moves a pixel before release leaves the new card selected** when the new card landed under the pointer (Astra). Y47.8 says that press selects nothing; a click with no movement does select nothing. Nothing is lost and Esc or the next click clears it. The owner, asked on 11 December 2026: "I kind of want to leave this, it's not something we can call 'annoying' until it's in use". Not fixed.
- **Double-clicking the card that a new text pushes down selects the new text and opens nothing** (both reviewers): the first press selects the card pressed, as Y47.8 says, and the second lands on the new card now under the pointer. Double-clicking the card where it now lies opens it. Y47.8 is about the press that ends the edit; following the card through a whole double-click would be a further rule. Dismissed in the light of the owner's answer above.
- **The caption outline shows the dragged text at its present width beside the picture at its present size** (both reviewers). In a narrow column the picture then shrinks and the caption wraps so that the pair fits its place (Y49 point 3), so the outline can reach over the next column and the caption land narrower. Side and squareness are right, which is what Y49.7 asks. An outline of the fitted pair belongs with making room while you drag (Step 8c-3), if anywhere.

Dismissed: a card left unpressable until a reload if Fabric's own search for what is under the pointer threw in the middle of the press (Astra; reached only by replacing that function in a test).

Test gaps both reviewers found, closed by tests only: removing the line that switches a passed-over card back on, and removing the line that marks the board changed when a size is set mid-typing, each passed every committed test.

#### N3. Every card of a note carries the same words in every undo step

Replaces N2. N1 stands.

1. When an edit of a note card ends with its words changed, every other card of that note on the board takes those words in the same undo step. Undo takes every card of the note back together and Redo forward together, straight away, with no save to wait for.
2. That step sizes those cards as a card is sized when its words change, and arranges the layout frames holding them (Y20).
3. Any other step that changes a note card's words does the same in that step (an accepted proposal that changes them is one; the implementer lists every such place from the code).
4. While an edit is open, the note's other cards keep the words they had. A save made during a pause in typing writes the file and changes no card.
5. The answer to a save hands nothing round. The code that did (N2's rewriting of chosen undo steps when a save answers) is removed.
6. Going from one card of a note straight into another: the first edit ends first, so the second card opens holding the first card's words, and typing nothing in it changes nothing and writes nothing new to the file.
7. Finishing an edit in a second card while the first card's save is still out: the words of the edit that ended last are what every card, the file and the history end with. Nothing typed is lost.
8. Words changed in the file from outside still go to every card and every kept scene as they do today (N1), and merge into a card open for typing as they do today.

A test both reviewers asked for: both cards looked at straight after Undo, without waiting for a save. Rewriting every undo step must fail a test.

**Settled by the tests of N3 (11 December 2026).** The tests were written first (`e2e/noteCards.spec.ts`, `src/editor/Editor.noteCards.rules.test.ts`); on the code before the fix 17 of 24 fail and 7 pass, the 7 being what must not break (N3.8, an edit that changes nothing, and steps kept apart when each save answers before the next edit). Writing them turned up two things the points above did not say:

- **N3.4 is about this tab's own typing and saves.** When the file changes from outside while a card of the note is open for typing, the note's other cards take the merged words at once, as they do today (N3.8); they are not held back until the edit ends. When the edit ends, every card holds the same words.
- **N3.3 covers a format set on a whole note card** (a heading level given to a selected card, for one): it changes the note's words, so every card of the note takes it in that step.

**N3 as built (11 December 2026).** One place hands the words round: the editor's `commit`, which every undo step passes, finds a note card whose words differ from its record in the step on screen and gives them to the note's other cards before layout frames are arranged and the step is recorded. The steps that reach it: the end of a text edit, an accepted proposal, a format set on a whole card, Restore of a change made outside. Choose file… and Turn into note take their words from the file and have nothing to hand round; Undo and Redo put back steps in which the cards already agree. The handing round at a save's answer, N2's rewriting of chosen steps and its `where` argument are removed. None of the 24 tests written first needed a change; two were added. What building it settled, each small:

- **While a card is open, only its words are saved.** Without that, a pause save was followed by a second save that wrote another card's old words over the typing.
- **Two cards of one note changed differently in one step** (only a proposal that rewords both can do it): the card typed into last wins, otherwise the front-most, and every card shows that wording.
- **A board save made while you type** stores the open card with your typing and the note's other cards with the words they had. Reopening reads the file, so every card then shows the typed words.
- **Only a board kept in a folder** has notes, so nothing changes for a board kept in the browser.

Left alone: going from one card of a note straight into another, the second edit still compares a change from outside against the file as it was when the first edit began. A change from outside, during the second edit, to a line typed in the first would show as a marked clash and not as a quiet replacement. Nothing is lost.

#### After the first reviews of N3 (commit 6d7e727e, 11 December 2026): back to the owner

**N3 is not done, and nothing more is fixed in it until the owner chooses.** Sol (`gpt-6.2-sol`) used three cards of one note as someone who also edits their notes in another editor; Astra (`gpt-6.2-astra`) looked for any sequence that leaves cards, file, saved board and history disagreeing. What N3 was built for held for both: typing in one card and leaving every way, going from card to card with and without typing, saves held back and answered late, Undo and Redo straight away, outside changes, Restore, rename, a missing note, duplicates, deleting cards, a card in a masonry frame growing with the card under it keeping its gap, and a cancelled drag, scale and crop (N1). Only the changed paragraph of a file with front matter, a table and a comment was rewritten.

But several cards of one note was flagged above low again, for the third review in a row and the first of this design, and this time with a fault met in ordinary use. All four come from one thing: the step works out which card changed by comparing each card with the step before, and that guess is wrong in more ways than the tests knew.

1. **Changing the font size while typing loses the sentence** (Astra; the coordinator's priority: high). Two cards of one note. Type a sentence in one, pause so it is saved, change Font size in the panel, press Esc. The size change records a step while the card is open, holding the new words on that card and the old on the other; at Esc the typed card matches that step, so nothing is handed round. The cards then disagree, the file is written back and forth between the two versions without end, and a reload while it holds the old one, followed by any save, leaves the old words on both cards, in the file and in the board, with nothing to undo. The commit before kept the sentence.
2. **A line put back by hand after a change from outside is overruled** (Astra; medium). Type in A, let it save, add a paragraph to the file from outside, then in A change your line back to what the file says and press Esc: the other card, still holding your earlier line, is taken as the one that changed, and A jumps back. Undo recovers it.
3. **Add note… straight after an accepted rewording brings the old words back** (Sol; rare, fixed only as a fault that writes older words over a file). Within half a second of accepting a rewording or setting a heading, or during a slow save, place the same note again: the new card is built from the file, which does not hold the new words yet, has no step before to be compared with, and its old words are then written over the file in turn with the new.
4. **Two cards in different typefaces make the file change without end** (Astra; medium). One card set whole to Serif, the other not; give one word Serif in the other. The same words come out as different Markdown from the two cards, each save finds the other card differing, and the file alternates. The commit before lost the word's typeface and then settled.

The choices, for the owner:

- **Simpler still: one card of a note is the one you type in, and the others follow it.** The first card placed is the note's own; every other card of that note on the board shows its words and cannot be typed in (double-click takes you to the note's own card). Only that card is ever saved, and every step gives its words to the others, with nothing to work out. All four faults go, because there is one source by rule. A person keeps the same note in two places and loses typing in whichever is nearest. It adds what a follower looks like and what happens when the note's own card is deleted, which would come to the owner as worked examples first. One implementer round and its reviews.
- **Cut: one card of a note on a board.** Add note… on a note the board already shows goes to its card; Choose file… does not offer a note the board already shows; a proposal that adds a second card of one is refused. A board that already holds several keeps the first and gives each of the others a file of its own, as Duplicate does (T6). A person can no longer show one note twice on one board; a note on several boards is untouched. All four faults go with the mechanism, and so do N2, N3 and the handing round. One implementer round, mostly removing, and its reviews.
- **Fix again: keep N3 and name the card that changed.** The card typed into, or changed by a command, is recorded as the source of its step, not worked out; a step recorded while a card is open hands its words round too (so the other cards change when you change the size mid-sentence); a card just added takes the board's words; and the file is written from the note's one wording, not from whichever card differs. One round in code flagged three times, with four more rules.

The coordinator's recommendation: cut. Duplicate and paste already give a copy a file of its own, so the same note twice on one board was only ever reached through the two pickers, and three designs for keeping the copies in step have each failed a review.

Until the owner answers, commit 6d7e727e stays as it is, unpushed. Its fault 1 needs two cards of the same note on one board.

Also found, the same on the commit before, dismissed as rare: Undo, then deleting a note's last cards within half a second, then Undo of the delete, brings the cards back with words the restored file does not hold (Astra). A line typed with a leading space and a Markdown marker stays literal on the card it was typed in and shows as a heading on the note's other cards (Sol). Three hundred cards of one note on a board make leaving the text take about a tenth of a second (Astra).

Test gaps both reviewers found, to close whichever way is chosen if the code survives: removing the guards on the open card, and always taking the first changed card, passed every committed test.

#### N4. One card of a note on a board (the owner chose the cut, 11 December 2026: "Go with this")

Replaces N2 and N3. N1 stands. Keeping several cards of one note in step on one board is taken out; nothing is built to do it.

1. **A board shows a note on at most one card,** in every undo step.
2. **Add note…** lists a note the board already shows with the words `On this board`. Choosing it selects that note's card and brings it into view when it is not wholly in view, and adds nothing: no card, no undo step, nothing to save. The picker closes as it does after any choice.
3. **Choose file…** does not offer a note that another card of the board shows.
4. **Duplicate, paste and Turn into note** are unchanged: a copy gets a file of its own (T6), and a new note gets a name not yet taken.
5. **A proposal that adds a card of a note the board already shows is refused when it is filed,** with a sentence naming the note; so is one that adds the same note twice. A change that was fine when filed and finds the note on the board when it is looked at again is out of date, says why, and can only be rejected.
6. **A board that already holds several cards of one note** (a board from before this rule, or one written by hand) keeps the note on the first of them in stored order. Each of the others is given a file of its own with the words it shows, named as a duplicate's is (T6), with no undo step. Such a board is the one case in which opening may write; a board the app can make still opens without writing anything.
7. **A note on several boards is untouched:** each board has its one card, and they follow the file as they do today.
8. **Removed:** the handing round of words between cards of one note (N3's `shareNoteWords` and what it needed; N2 went with N3), and every rule of the tests that needed two cards of one note on a board. What is saved for a note is its one card's words.

Small things decided with it: the picker says `On this board` so that choosing such a note and seeing nothing added is expected; and the sentences of point 5 follow the forms the proposals already use (`… is already on this board.`, `… was added to this board since.`).

**N4 as built (11 December 2026).** The tests were written first (`e2e/noteOnce.spec.ts`, ten browser tests on a real folder; `src/model/proposals/noteOnce.rules.test.ts`, five): on the code before, 9 of the 15 failed and 6 passed, the 6 being what must not break. None needed a change. Removed: `shareNoteWords` and `typedCard` in the editor, the choice among several cards in `noteSync.ts`, and the tests of N3 (`e2e/noteCards.spec.ts`, `src/editor/Editor.noteCards.rules.test.ts`); tests that used two cards of one note for something that still exists (an outside change, a cancelled drag, a rename, the bin) now use one card, or the same note on another board. N1 is untouched: a change from outside still reaches every undo step.

How each way a card comes to show a note keeps to point 1: Add note… selects the card already there (looked for before the file is read and again after); Choose file… does not list such a note and refuses one anyway; Turn into note takes a name not yet taken; Duplicate and every paste, from another board or tab too, give the copy a file of its own; a proposal is refused when filed or goes out of date before Accept; Restore changes words only; Undo and Redo put back steps each made by one of these; a second tab's save is never taken in (this tab's next save is refused); and a board that opens is split (point 6), in one place.

What building it settled, each small:

- **Note names are the same whatever their capitals** (`pressing notes.md` is `Pressing notes.md`), as file names are on Windows and macOS.
- **A proposal that adds one note twice** is refused at the second change: `Change 3: Existing note.md is added by change 1.`
- **On opening an older board (point 6), each extra card's new file holds the words the board stored for that card,** not the note file's words, so a card whose stored words differed keeps what it showed.
- **A board opened read-only that holds several cards of one note is not split.** The first card follows the file and the others keep their stored words until the board is opened where it can be changed.
- **A copy whose file cannot be made stays waiting:** read-only, with the message that the copy failed, until the board is opened again, which gives it its file. Before, it became a second card of the same note. The implementer called this medium; the coordinator counts it small because it takes a failure to reach, and put the alternative to the owner (the copy becomes an ordinary text you can type in).
- **Choose file… with every note already on the board** shows the picker's existing `No note matches.`
- **Add note… on a note already shown** waits for the panel of the selection to be drawn before judging whether the card is wholly in view, as opening a board at an item's address does.

Left alone, rare: a proposal filed before this rule that adds one note twice can still put two cards on the board when both rows are accepted together (the next opening splits them); and a missing card whose old file name a rename gives to another note names the same file as that note's card.

#### After the first reviews of N4 (commit 91d6a804, 11 December 2026)

Sol (`gpt-6.2-sol`) kept notes on two boards of a folder and edited them from outside as well; Astra (`gpt-6.2-astra`) looked for any sequence that leaves two cards of one note, a file with words its card does not show, or words lost. Both would keep N4 open. The coordinator set the priorities by whether a person meets the thing in ordinary use, and differs from both: one finding is fixed, the rest are rare and are written down.

What held, for both: one card of a note typed into at any speed, left by a click and by Esc, with Font size, a heading and a typeface changed in the panel while typing, and a reload straight after (the sequence that lost a sentence in the commit before); changes from outside while the card is closed, open and with a save out; Restore and dismiss; a note in a Column and a Masonry frame growing and shrinking; Add note… on a note already shown, in view and far away, at 5% and 400%, locked, behind another card, while another text is open; Choose file…; Duplicate, paste on the same board, into another board and from another tab, cut and paste, Alt-drag; proposals through the command line and the HTTP API, one row, Accept all, two proposals adding one note; older boards with two, three and ten cards of one note; a board with one card per note opening without a write, checked by the files' modified times; a read-only opening; the same note on two boards.

**To fix, once (rule N5). Words typed into a note are never replaced by the first reading of its file** (Astra; the same on the commit before). When a board opens each note's file is read once. A card opened for typing before that read has answered loses what was typed when it does: the file's words replace the sentence on screen and in the saved board, and nothing brings it back. The read answers in a few thousandths of a second on a local disk, so it takes a slow or cloud-synced folder to meet; it is fixed as the one kind of rare fault that is: one that destroys work with no way back. Until a note's file has been read for the first time, its card cannot be changed, as a copy waiting for its file cannot.

Dismissed as rare, with what a person would have to do. In each the words are still on a card, in the board or one Redo or reload away unless said:

- **A name a deleted or missing card still holds, taken again** (both reviewers; the same on the commit before). The name chooser counts a name as free when no file of that name is on disk, though a card of the board names it. So: delete a note's card, rename another note to that name, Undo the delete; or with a Missing note on the board, turn a text into a note of that name, rename another note to it, or Duplicate the missing card. Two cards then name one file, the file takes the first card's words, and the next opening gives the second card a file of its own. The root is one rule the owner may want: a name a card of the board names is taken whether or not its file exists. It adds a list of names to what the editor sends when a note is made, copied or renamed, and a round of review.
- **An older board with several cards of one note** (both): with the note's file also missing and the cards holding different words, opening it can lose one card's stored words for good (Astra, with names differing only in capitals; Sol saw the cards share a file until the next opening); with the making of a copy's file slower than the reading of the note, Undo of something else gives the copy the note's words. Only boards from before N4 can be like this, and none matters yet.
- A proposal filed before N4 that adds one note twice, accepted with Accept all, puts two cards on the board (Astra; the next opening splits them).
- A copy whose file could not be made, whose original is then deleted, stays a Missing note after reopening (Astra).
- The same older board opened in two tabs at once leaves an extra note file nobody shows (Astra).
- The same on the commit before, and not from N4: a second tab on another board showing the same note keeps the old words until it is reloaded when the words were typed in Yuriful (a change made outside reaches it at once); a card whose stored path differs from the file's name only in capitals does not follow a change from outside until a reload; a change from outside during a slow save, Esc, then Undo and Redo leaves the typed words out of the file.

Test gaps both reviewers found, closed with tests only: removing the two checks in `relinkNote`, and letting `cardOf` return a copy still waiting for its file, each passed every committed test. The two tests of commit 09e85f58 were confirmed: each fails with its line removed.

This is the first review of N4. If the review of N5 flags the notes above low again, the area goes back to the owner.

**The owner on the name a missing card still holds (11 December 2026):** "Probably better to leave it as is now then, unless it becomes an annoyance which I doubt since the user would see 'missing note' and would look to find it anyways". Left as it is; no rule about taken names is added.

#### N5 as built (11 December 2026)

1. Until a note's file has been read for the first time after the board opens, its card cannot be changed: it is read-only as a copy waiting for its file is (`readOnly` in `noteSync.ts`), and the panel shows its File field and word-format buttons greyed out. It shows the words the board stored, can be selected, moved and deleted, and is still the note's card (Add note… on it selects it).
2. When the read answers, the card shows the file's words and can be changed. A missing file makes it a Missing note, as before. A read that fails is asked again every two seconds while the board names the note.
3. A note whose words the tab already has (placed by Add note…, linked by Choose file…, made by Turn into note, a copy's new file) can be changed at once.
4. Nothing else changes, and opening a board still writes nothing.

The tests were written first: on the code before, the typed sentence was replaced by the file's words. The two test gaps of the review are closed: a waiting copy first in stored order never writes its words to the original's file, and Choose file… refuses a note placed on the board while its file was being read.

What building it settled, each small: a note renamed in another tab before its first read is read at its new name; a note card added by an accepted proposal is read-only for the moment until its file is read; alignment, colour, paper and height can be set during that moment, since they change the card and not its words.

Left alone, rare: a rewording accepted in the Proposals panel in the moment before the note's own first read answers is replaced by the file's words (the panel reads the note itself, so Accept is possible then); a note whose file cannot be read stays read-only with nothing shown to say why.

#### After the re-reviews of N5 (11 December 2026): the fix rounds of one card of a note are done

Two re-reviews of `4298c628`, one using the app as a person would and one adversarial, each in a real browser on real folders. Neither could make the first reading of a note's file replace words a person had typed, with the read held, failed twice, or with no delay on a board of thirty notes. Neither reported anything above low, so by the stopping rule this step is done.

Left as they are, each rare, with what brings a person out of it:

1. **A note whose stored name differs from its file's in capitals only, renamed from another tab.** It takes a file renamed by capitals alone outside Yuriful while it was closed, the same note on a second board, both boards open, and a rename in the second. The card in the first tab then cannot be typed into until another card is moved or the page is reloaded. Nothing is lost. Before N5 that card stayed editable, so this one is new with the fix.
2. **A rename in one tab that crosses the first read in another.** If the old name's read comes back "not found" before the tab hears of the rename, the card says Missing note though its file is there under the new name. A reload reads it. It was so before N5.
3. **A copy made while a board with out-of-date stored words is still opening.** Duplicate during a slow first read, let the original's read answer before the copy's file is made, then undo some other step: the copy takes the original's newer words. The board's history file keeps the earlier words. It was so before N5.
4. **Two tabs, one answer from the folder held back.** After both tabs' words are merged into the note, Undo then Redo in one tab leaves the other tab's version only. The history file keeps the paragraph. It was so before N5, and is the two-tab case already listed above.

One gap in the tests, found by both: nothing failed when a note the tab has no record of yet was treated as already read. A test of that is added on its own.

The review brief asked whether Enter opens a selected note for typing. It does not, for a note or for any text: that was the brief's mistake, not a finding.

### Grid, made exact (Step 8c-1, the engine only; decided on 11 December 2026 under the owner's go-ahead for the night)

The owner settled that a grid's cells are squares and that a tall note stretches its row (F10). Z4 filled that in. Building it needs four things said exactly; they are decided here by the coordinator, the owner having let medium decisions be taken overnight as an experiment, and each is drawn for them to overturn ([agent-canvas-layout-grid-questions/make.cjs](agent-canvas-layout-grid-questions/make.cjs)). The engine part is built first, on its own, because it touches only `src/model/frameLayout.ts`; the editor's side of Grid stays in Step 8c.

**Agreed by the owner (11 December 2026):** having looked at the drawings, the owner agreed with all three drawn choices: every picture fitted to the same square (G5), a caption adding its own height (G6), and the cell left empty before a two-cell picture (G2). G8 was not drawn and stands as decided.

- **G1. Columns and cells.** A grid frame shows `shownColumns` columns of `columnWidth` (M2). A cell is a square of that side. Nothing remembers a column in a grid (M3): `column` is ignored and no place reports one.
- **G2. Filling.** Pieces take cells left to right, top to bottom, in order. A piece with `span: 2` takes two cells side by side, a slot two columns and one gap wide; when only one cell is left in the row, that cell stays empty and the piece starts the next row. With one column showing, `span` is ignored. **Decided:** the empty cell is left empty, so reading the frame left to right and top to bottom always gives the order the cards are in. Not chosen: the next one-cell card moving up into it, which wastes no cell and puts cards on screen out of their order, so that a card dropped after another can land before it.
- **G3. Two kinds of piece.** `LayoutPiece.flows` marks a text card. `Fit` takes an optional third argument: `fit(id, width, height)` is the size of the piece fitted to a slot that wide with its picture no taller than `height`. The editor supplies both; the engine still knows nothing of images, text or captions.
- **G4. A text card** takes its slot's width, is as tall as `fit(id, slotWidth)` says, and sits at the top of its cell.
- **G5. A picture is fitted inside the square,** whatever its row: `fit(id, slotWidth, cell)`, the slot's width being two cells and a gap for a two-cell picture. Its box is centred across its slot and down its row, so in a row a note has made taller it sits in the middle of the taller row. **Decided:** pictures are not enlarged when a tall note stretches their row, so every picture in a grid is fitted to the same square and the rows keep one rhythm. This replaces Z4's "brought down to the row's height". Not chosen: a picture growing to fill a stretched row, which makes pictures in a row with a long note larger than the pictures in the rows around it.
- **G6. A caption adds its own height.** The picture is fitted to the square and its caption goes with it as it does everywhere (Y21, Y46), so a captioned picture's box can be taller than the square. **Decided:** that stretches the row, as a tall note does. Not chosen: picture and caption fitted together inside the square, which makes a captioned picture smaller than its neighbours and needs the caption measured again at each size tried; treating a captioned picture as a note, which would let a tall photo with a caption stretch its row to its full height.
- **G7. A row's height** is the cell's side, or its tallest box when that is taller (G4, G6). Rows are `LAYOUT_GAP` apart, the first `LAYOUT_PAD` under the frame's top.
- **G8. Drops** use the left and right halves of the pieces' boxes (Y12), the nearest box when the pointer is in none, and L1's rule for a card dragged within its frame. Nothing new is built for them. **Decided:** a drop on an empty part of a cell is judged by the nearest box, not by the cell, so the rule stays the one already reviewed. Not chosen: judging by cells, which would need the arrangement to report each piece's cell as well as its box.
- **G9. Arranging twice changes nothing** (Y14). A frame narrower than one slot follows M2 and M11. A size `fit` gives that is not a positive number falls back to the piece's `aspect`, as in the other layouts: a text card whose height is not a positive number is then its slot's width and that width divided by `aspect` tall (the width `fit` gives for a text card is never read, G4), a picture the largest box of that `aspect` inside the slot's width and the cell's side. A width `fit` gives that is wider than the slot is held to the slot's width, the height kept. An empty frame arranges to nothing. The answer has one place for each piece, in the pieces' order.

For Step 8c, found while building the engine: `dropMovesNothing` (`src/model/frameLayoutDrop.ts`) measures every card at its slot's width and ignores the third argument of `fit`. Before the editor lets a grid through, it needs the grid's measure, or putting a picture narrower than its cell back where it was would count as a change: an undo step and a rewritten order for nothing.

#### After the reviews of Step 8c-1 (commit 9e7b44d1, 11 December 2026)

Both reviews found nothing above low priority, so Step 8c-1 is done. Sol worked 108 places and 544 drops on boards a person would make, and each of the five breaks named in its brief failed at least one test. Astra checked 4,096 random grids with about 1.2 million drops. Column, Masonry and Rows gave the same answers as before the change.

Dismissed as rare: a card measured at a height near the largest number there is, or a frame placed about 2^58 units away, gives places that overlap or lie outside the reach; a fit that answers differently each time it is asked gives a different arrangement each time. Not a fault: moving the pointer down from one row to the next changes the drop position by a whole row.

Tests to add with Step 8c's tests, since they cost no round there: the seeded grids go up to eight columns (they stop at six); `fit` is called exactly once for each piece, in order (the tests accept more); a drop in the gap between two rows and one below the last row.

For Step 8c, from Astra switching Grid on in a scratch copy of the editor. Each is something a person would see if the editor only let Grid through:

- The editor's two lists of pieces (`frameArrange.ts`, and the one the drop check builds in `Editor.ts`) must mark a text card `flows`, or a short note floats in the middle of a row beside a tall one.
- The editor's picture fitter must fit a picture inside the cell's side when it is given one, or a portrait is drawn at the whole slot's width and stretches its row.
- A picture with a caption beside it must come out no wider than its slot in a grid too (Y46), or the caption covers the next cell.
- The Columns stepper in the panel and its command are open for Masonry only; Grid needs them (F12).

### Making room while you drag (Step 8c; F4)

- **Y34.** While one or more items are dragged and the dragged centre is over a layout frame's reach, that frame's other members are drawn where they would be if the drag ended now. A layout frame the items came from is drawn closed up.
- **Y35. Only a preview.** Records, history and saving see none of it: `getDoc` still gives the board as it was when the drag began.
- **Y36. No flicker.** The place is worked out against the frame as it stood when the drag began (L1), not against the preview, so it changes only when the pointer crosses into another place's half.
- **Y37.** The dragged items follow the pointer at their own size until release, then take the frame's (Y21).
- **Y38.** Dragging a frame makes no room anywhere. A locked item cannot be dragged, so it starts none of this.
- **Y39. The side handles of Y29** are built here, with Grid.

### Step 8c, made exact (decided on 11 December 2026 under the owner's go-ahead for the night)

Step 8c is built as two steps, each reviewed: **8c-2**, Grid in the editor, and **8c-3**, making room while you drag together with the side handles. Y34 to Y39 above stand; these rules say exactly what they mean. Where a rule here is a choice the owner was not asked, it says **Decided** and names what was not chosen; the spatial ones are drawn in [agent-canvas-layout-span-questions/make.cjs](agent-canvas-layout-span-questions/make.cjs).

**Agreed by the owner (11 December 2026):** having looked at the drawings, the owner agreed with all four drawn choices: a card grows toward the handle you pull, and takes the column on the other side where there is none (H4); the frame is drawn as letting go would leave it while you pull (H3); in a grid the caption beside a tall picture takes the room the picture leaves (E4). D2 and D9 were not drawn and stand as decided.

#### Grid in the editor (Step 8c-2)

- **E1. Grid is offered** in the Layout control between Column and Masonry. Every rule that speaks of a layout frame (Y16 to Y33, Y41 to Y46, L5, and the proposals rules that follow them) holds for a Grid frame as it does for Column and Masonry.
- **E2. The Columns stepper** is there for Masonry and Grid (Z3), shows the number set (Y41), and its + stops at what fits (L3). In a Grid frame changing the number changes nothing else: no card's remembered masonry column is touched (M3), and if the frame goes back to Masonry a card that remembers a column the frame no longer has is dealt (M4).
- **E3. What the editor measures for a grid** (G3 to G6). A text card is marked `flows`: its slot's width (L5), its own height (Y21). A picture is fitted inside its slot's width and the cell's side, whichever stops it first. A tilted picture or text: the box around it is fitted the same way (Y11), a tilted text by its letter size as in the other layouts. A picture with a caption above or below: the picture is fitted as if alone, the caption is the picture's width (Y21) and adds its height (G6).
- **E4. A picture with a caption beside it, in a grid.** First Y46: picture and caption are narrowed by the same share until picture, gap and caption are the slot's width. When that leaves the picture taller than the cell's side, the picture is brought down to the cell's side and the caption takes the rest of the slot's width. Either way the pair is exactly its slot's width, and arranging it again changes nothing (Y14). **Decided.** Not chosen: narrowing both by the same share again, which leaves the pair narrower than its slot and, measured from the pair as drawn, gives a different answer each time the frame is arranged.
- **E5. Dropping a card back where it was** changes nothing in a grid either (Y26): the check measures a card as E3 does.
- **E6. Arrivals without a point** (pasted with no pointer over the board, added by an agent) go last, as in Column. Turning Grid on from Freeform puts the cards in reading order (Y16).
- **E7. Reading.** A Grid frame is read in its stored order (M13), which is the order it shows.

#### Grid in the editor as built (Step 8c-2, 11 December 2026)

Built against 37 tests of E1 to E7 written first (28 failed on the code before, as they should); two browser tests were added while building. One question, `arrangedLayout` in `src/model/frameLayout.ts`, now says everywhere whether a frame keeps its cards arranged, so Grid is let through by the editor, the caption outline, the frame's preview and the proposals alike. The arrangement and the drop check take their cards from one place (`FrameArranger.pieceOf`).

What building it settled, each small:

- **A turned note in a grid** sits at the top of its cell and is sized by its letter size to the slot's width, as any note is and as in Column and Masonry. It is not fitted inside the square the way a picture is (E3 could be read either way).
- **A turned picture with a caption beside it** gets E4 as an upright one does, judged by the box around the picture.
- **Dropping a card back where it was** (E5) measures every card by the width and height it stood at. Column and Masonry read only the height, so nothing changes for them.
- **Lowering Columns in a grid** leaves every remembered masonry column alone (E2); in Masonry it still forgets them all, as before.

Four of the tests written first were changed, each by a line or two: a local helper removed once the type allowed `grid`; a nudge of 5 the other way, away from a picture (see the open question below); in the test of a new text, the Text-tool press moved off a card into the gap beside it (a press on a card selects the card) and a wait for a save added before a "not changed" check; and a seeded picture that nothing showed taken out, since opening the board rightly prunes it.

**Open question for the owner, met while building and not new with Grid.** In every layout frame the cards stand 12 apart, and a text released within 14 screen pixels of a picture's edge becomes that picture's caption (the dashed outline shows it before release; Ctrl at release prevents it; the caption-snap preference turns it off). So a note let go in a cell beside or under a picture can become the neighbour's caption instead of taking the cell. The same holds in Column and Masonry since Step 8b. Nothing is changed here; the reviewers of this step are asked to count how often it happens when reordering as a person would, and the answer goes to the owner with drawings before Step 8c-3 (making room while you drag), which shows where a dragged card will land.

#### After the reviews of Step 8c-2 (11 December 2026): Grid in the editor is done

Sol (`gpt-6.2-sol`) and Astra (`gpt-6.2-astra`) each reviewed `02b927b0` in a copy of their own, using a grid as a person would and then trying to break it. Each of the six breaks made on purpose failed a committed test, for both. The same reviews covered the tests-only commit `3b8d3343` (both confirmed its tests fail with the guard taken out) and the test servers' cache folders (`c0a56fea`). The coordinator set the priorities. Two findings were above low and went to the owner with drawings; the owner kept both as built, so nothing was changed and no further round is owed.

- **A caption under or over a picture that is narrower than its cell is held to the picture's width (E3).** Under a tall, narrow picture the words wrap a word or a few letters to a line; with 36-point letters on paper a caption reached 5.23 units into the note below (Astra). Drawn for the owner: as built; the caption as wide as the cell with the picture centred; the caption as wide as the cell with the picture at the cell's left edge. **The owner: as built.** E3 stands.
- **A note let go next to a picture becomes its caption** (the open question above; in every layout, since Step 8b). Reordering as a person would, without Ctrl: Sol counted 12 of 24 drops in a grid, 6 of 12 in masonry and 5 of 12 in a column; Astra 12 of 40, 7 of 20 and 6 of 20. The dashed outline showed before every one and Undo took each back; captioning on purpose worked every time (12 of 12 and 5 of 5). Drawn for the owner: as now; a drop in a layout frame always moves the card; that, with Ctrl making the caption. **The owner: as now**, in their words: "the user can just move it wherever they want if they want it to go back because yuriful behavior didnt match their intent they can just move it back". The snap rule stands in layout frames as everywhere.

Dismissed as low: a turned note's width differs by about 0.03 after Columns is lowered and raised again; a side caption in 360-point letters overflows its cell, in Grid and Masonry; a sentence of the README about a new text's width, reworded in `4d5943d4`. On the cache folders: a port given as a fraction could match another run's folder, and a test server that survived a failed stop could share a folder with the next; neither is met in ordinary runs.

#### Making room while you drag (Step 8c-3; Y34 to Y38, F4)

- **D1. What starts it.** A drag of one or more images or texts (a caption goes with its picture), in a selection that holds no frame. Nothing else does: not a frame being dragged, alone or in a selection (Y38), not a scale or a turn, not a file held over the board from outside.
- **D2. What you see is what letting go would do.** At every movement of the pointer, every layout frame that would gain or lose a card if the drag ended now is drawn as that release would leave it, the dragged cards left out: the frame they would join shows the place open, in masonry in the column they would take, at the size the frame would give them (Y21, E3); a frame they would leave is closed up. A frame that neither gains nor loses is not touched. **Decided:** the preview is the release exactly, also for a note, whose height at the column's width is measured for the preview without re-wrapping the note you are holding. Not chosen: opening a place by the dragged card's present proportions, which is right for a picture and wrong for a note, so that the cards under a note would shift once more when you let go.
- **D3. Judged as the release is.** The frame is the one the existing rule makes the owner, against the reaches as they stood when the drag began (Y13, L1); the place is `dropAt` on the arrangement as it stood, with the pointer (L1, L2, L4, M8, G8). So nothing moves until the pointer passes the middle or half of another card (Y36), and while a dragged card is over its own place its frame is drawn as it stood.
- **D4. The dragged cards keep their own size, angle and words' wrapping** under the pointer until release (Y37).
- **D5. At release no card but the dragged ones moves:** each is already where it is stored. The dragged cards take their places and sizes.
- **D6. Only a preview (Y35).** While the drag lasts, `getDoc`, a save, the history, the reading form and the frames' stored previews give the board as it was when the drag began. A live picture an agent asks for during the drag shows the board as it is drawn, as it shows any drag in progress (Slice 6, L11; the tests' author found that this rule as first written contradicted it, and the settled rule stands). Esc, a lost window and the board going read-only put every card back where it stood (Y32). A drag let go where it began makes no undo step and leaves the board saved.
- **D7. The highlight** of the frame that would gain the cards is on the same frame the preview opens.
- **D8. Scrolling at the board's edge, and zooming, while dragging:** the preview follows the pointer's place on the board.
- **D9. A selection that holds a frame makes no room,** whatever else it holds; the release still arranges (Y20). **Decided.** Not chosen: making room for the loose cards carried along with a dragged frame, which would have a frame's contents rearranging under a frame moving over them.
- **D10. At a picture's edge the cards hold still.** While the dashed caption outline shows (a dragged text within reach of a picture's edge, judged against the pictures where they are drawn at that moment), no card moves: every frame stays drawn as it was at the last movement of the pointer before the outline showed. Letting go there makes the caption as it does today, and the frame arranges then; this is the one release after which cards other than the dragged ones can move (D5). When the outline goes, the preview follows the pointer again. With Ctrl or Cmd held, or the caption-snap preference off, there is no outline and D2 holds throughout. **Decided on 11 December 2026, after the owner kept the snap as it is.** Not chosen: drawing the frame as the caption would leave it while the outline shows, which narrows a picture that takes a caption beside it, moves its edge away from the dragged text and so makes the outline come and go as you hold still.

Known limit to record: a file dragged in from outside the browser shows the frame it will join and makes no room; its size is not known until it has loaded.

#### Side handles and two-column cards (Step 8c-3; Y29, Y39, F7)

- **H1. Which cards.** One selected, unlocked image or text that belongs to a Masonry or Grid frame showing two or more columns has its left and right side handles and its turn handle, and no other handle. A caption has none. With one column showing, or in a Column frame, a card has only its turn handle (Y29).
- **H2. The dragged width** is the distance, across the board, from the edge of the card's place opposite the handle to the pointer. The card is two columns wide when that is more than one and a half columns (Y15, `columnWidth`), else one.
- **H3. You see it as you pull.** While the handle is held, the frame is drawn as letting go would leave it (D2): the card at one column's width or at two, the other cards round it. The card is never drawn at a width in between, and a picture is never stretched out of shape. **Decided.** Not chosen: the card following the pointer and taking its width when you let go, which stretches a picture out of shape while you pull and moves every other card only at the end.
- **H4. Which two columns, in masonry with all its columns showing.** Pulled by its right handle, the card takes its own column and the one to its right; by its left handle, its own and the one to its left, and it remembers the left of the two. Where there is no column on that side (the right handle of a card in the last column, the left handle of one in the first), it takes the one on the other side, as M4 places a two-column card. Brought back to one column by its right handle it keeps the left of its two columns; by its left handle, the right. **Decided:** a card grows toward the handle you pull. Not chosen: always growing to the right (M4 alone), which makes a card pulled by its left handle grow away from the pointer.
- **H5. In a grid, and in masonry too narrow to show all its columns,** only the width is set: nothing remembers a column (G1, M5).
- **H6. Letting go** stores `span` (and in masonry the column, H4) as one undo step when either changed, and makes none when neither did. Esc puts the frame back (Y32). Nothing is stored before release (D6).
- **H7. A text card's side handles** set its columns in these frames, not its wrap width: the frame decides that (L5).

### Rows and scaled text (Step 8d; F5, F6)

- **Y40.** A text gains an optional `scale` (a positive number, absent meaning 1), stored like `span`. In a rows frame a text card is a tile: it keeps its shape and is drawn at the scale its row gives it, letters and all (F6). The scale stays when layout is turned off or the card leaves (spec 9.1). A text card alone in the last row is stretched to the frame's width (F5 with F6). Everything that measures, draws, hits or pictures a text card takes the scale into account; that list is written into the step's brief from the code before it starts.

#### Rows, made exact (Step 8d; 11 December 2026)

Y9, Y40, F5, F6, F9 and Z1 to Z3 stand; these rules say exactly what they mean. A survey of the code came first (what measures, draws, hits and pictures a text today; Astra, read-only). It showed that a corner drag already turns "this text is drawn so many times larger" into a letter size and a width, that nothing today keeps a scale on a text once a gesture has settled, and that the editor's `fit` is never called for rows, so letting Rows through the layout filter alone would place nothing.

**Asked of the owner with ten worked examples, and answered ("go with your recommendations", 11 December 2026):** a note that leaves a Rows frame takes the size its row gave it as its own size, so that **Size** says what the letters look like (R6; not chosen: a scale kept on the loose note that no control shows); and a note typed in inside a Rows frame grows over the row below while nothing else moves, the frame arranging when the edit ends (R8; not chosen: arranging at each keystroke as Y22 does in the other layouts, which re-scales the letters under the caret at every new line). R6 replaces the sentence of Y40 that says the scale stays when the card leaves; R8 replaces Y22 for a Rows frame.

- **R1. Rows is offered** last in the Layout control: Freeform, Column, Grid, Masonry, Rows. Every rule that speaks of a layout frame (Y16 to Y33, Y41 to Y49, D1 to D10, and the proposals rules that follow them) holds for a Rows frame as for the others, except where a rule below says otherwise. A member of a Rows frame has its turn handle and no other (Y29); `span` and remembered columns are not used and are left as stored.
- **R2. The row size (F9, Z1 to Z3).** The frame stores `rowSize?: 'small' | 'large'`, absent meaning Medium; the row heights are 120, 180 and 240. A **Small, Medium, Large** choice shows under Layout while the layout is Rows and follows the Layout control's guards (Y19). Choosing one arranges the frame and is one undo step. The value stays when the layout is switched or turned off.
- **R3. A tile's shape** (width over height) comes from what is stored for the card, never from where the frame last put it (M12):
  - a picture: its cropped size; turned, the box around it (Y11);
  - a text: its own wrap width and its own height, paper included (measured at its own letter size, or its fixed height when it has one), the scale left out; turned, the box around it;
  - a picture with a caption: the pair, measured with the picture drawn one row height tall. A caption above or below is wrapped to that picture's width at its own letter size (Y49), and the pair is that wide and as tall as picture, gap and caption; a caption beside it keeps its own width, level with the picture's top, and the pair is as wide as picture, gap and caption and as tall as the taller. **Decided.** Not chosen: the pair as it last stood in the frame, which is what M12 forbids.
- **R4. What the frame gives a tile.** `arrange` for rows gives each tile a rectangle of its own shape (Y9). A picture is scaled to it. A text is drawn at `scale`, the rectangle's width over the text's own width: its words, wrap width, letter size, paper and fixed height are untouched, and all of it is drawn that many times larger or smaller, letters and all (F6). A turned card keeps its angle and the box around it fills the rectangle. A picture and its caption are scaled by one factor and keep their side. Arranging again changes nothing (Y14).
- **R5. `scale`** on a text is a positive, finite number; absent means 1; anything else is dropped on load. A text has one exactly while it belongs to a Rows frame, or is the caption of a picture that does. What is stored for the text otherwise (`width`, `fontSize`, the heights, `drawnHeight`) is its own, unscaled; `left` and `top` are where it is drawn. A `scale` found on load on a text that is in no Rows frame is dropped. Everything that measures, draws, hits or pictures a text takes its scale into account: the list from the survey is in the step's brief.
- **R6. Leaving (the owner's answer).** In the step in which a text stops being a tile (dragged out, pasted or duplicated to somewhere that is not a Rows frame, its frame deleted, the layout changed to another or turned off, its picture leaving, moved by an accepted proposal), its scale is folded into it as a corner drag is folded today: letter size, wrap width and fixed or least height times the scale, rounded as a corner drag rounds them, and `scale` removed. It is then an ordinary text at the size it was drawn, and **Size** says that size. Turning Rows to Freeform so leaves every card where it stood (spec rule 58), to the rounding of a corner drag. Turned to Column, Grid or Masonry, the texts are folded first and then fitted as any text is (Y21). Undo puts the scale and the sizes back exactly.
- **R7. The controls inside a Rows frame.** **Size** shows and sets the text's own letter size; so do the other text controls. A change that alters the text's own height alters its shape, and the frame arranges in that step.
- **R8. Typing (the owner's answer).** While a text that belongs to a Rows frame, or a caption of a picture in one, is edited, no card moves or changes size, the edited one included: it stays at its scale and grows or shrinks downward, drawn in front of the other cards until the edit ends. The step that ends the edit arranges the frame (Y20). A new text started in a Rows frame follows Y47 as in the other layouts and joins as a tile of the shape it was typed at. **Decided:** drawn in front, for the length of the edit only and without changing the stored order; otherwise the line being typed could lie behind a photo of the row below.
- **R9. Making room while you drag (D1 to D10)** holds in a Rows frame: the place opened has the shape of the dragged tile, and the rows are drawn as the release would leave them. A note whose words arrive from its file, and a font that loads late, arrange a Rows frame without a step as they do the others (Y48, N1).

Known limits to record with the step: a long, narrow note in a row is drawn very small, and a short note alone in the last row very large (F5 with F6; give it its own frame, or widen it before it joins); on leaving a Rows frame a line can wrap differently once, by the rounding of the fold.

## Steps (each under about 1,500 lines, each reviewed before the next builds on it)

| Step | Scope | Key files | Depends on |
| --- | --- | --- | --- |
| **8a** | Pure arrangement: `arrange` for column, masonry and rows, `fitTilted`, `dropAt` (first `indexAt`), `reachOf`, `spanFromWidth`, `shownColumns`, `columnWidth`. Tests of rules Y5 to Y15 first, swept over 200 seeds, with the owner's drawn scenes as fixtures. | `src/model/frameLayout.ts` | none (alongside 7a) |
| **8b** | The `layout` and `span` fields, the control, on and off, staying arranged, joining, leaving, reordering at release, handles hidden, loading, reading order. Column and Masonry are offered. | `src/model/types.ts`, `doc.ts`, `frames.ts`, `reading/boardToMarkdown.ts`, `src/editor/objects.ts`, `Editor.ts`, `domScene.ts`, `previewCapture.ts`, `src/ui/Inspector.tsx`, `e2e/frameLayout.spec.ts` | 8a |
| **8c-1** | Grid in the engine: `arrange` for `grid` (G1 to G9), `flows`, the third argument of `fit`. Tests first. | `src/model/frameLayout.ts` | 8a (alongside the fixes of 8b) |
| **8c-2** | Grid in the editor: the Layout control and the Columns stepper for Grid, what the editor measures for a grid, a side caption in a grid, dropping back in place (E1 to E7). Tests first. | `src/editor/frameArrange.ts`, `Editor.ts`, `src/model/frameLayoutDrop.ts`, `src/model/proposals/scene.ts`, `src/ui/Inspector.tsx`, `e2e/frameLayoutGrid.spec.ts` | 8b, 8c-1 |
| **8c-3** | Making room while dragging (D1 to D9) and the side handles with two-column cards (H1 to H7). Tests first. | `src/editor/Editor.ts`, `frameArrange.ts`, `feedbackLayer.ts`, `objects.ts`, `e2e/frameLayoutDrag.spec.ts`, `e2e/frameLayoutSpan.spec.ts` | 8c-2 |
| **8d** | Rows, and the scale on text cards. README and Expected behaviour for the whole slice. | `src/model/types.ts`, `doc.ts`, `sizes.ts`, `src/editor/sceneLayer.ts`, `domScene.ts`, `objects.ts`, `textAdapter.ts`, `renderFrameBitmap.ts`, docs | 8c |

### Step 8a: the functions the tests are written against

All in `src/model/frameLayout.ts` (the existing `layout.ts` is align and distribute and is left alone), with no DOM or Fabric import.

```ts
export type FrameLayout = 'column' | 'grid' | 'masonry' | 'rows'
export const LAYOUT_PAD = 16
export const LAYOUT_GAP = 12
export const LAYOUT_MIN_SLOT = 120
export const LAYOUT_MAX_COLUMNS = 64
export interface LayoutFrame { left: number; top: number; width: number; height: number }
export interface LayoutSettings { layout: FrameLayout; columns: number; rowHeight: number }
export interface LayoutPiece { id: string; span?: 2; aspect: number; column?: number }
export type Fit = (id: string, width: number) => Size
export interface Placed { id: string; left: number; top: number; width: number; height: number; column?: number }
export interface Drop { index: number; column?: number; order?: string[] }
export interface Dragged { ids: readonly string[]; span?: 2; middle?: number }

export function shownColumns(frameWidth: number, columns: number): number
export function columnWidth(frameWidth: number, columns: number): number
export function arrange(frame: LayoutFrame, settings: LayoutSettings, pieces: readonly LayoutPiece[], fit: Fit): Placed[]
export function dropAt(frame: LayoutFrame, settings: LayoutSettings, placed: readonly Placed[], point: Point, dragged?: Dragged): Drop
export function reachOf(frame: LayoutFrame, placed: readonly Placed[]): LayoutFrame
export function fitTilted(size: Size, angle: number, slotWidth: number): { scale: number; box: Size }
export function spanFromWidth(columnWidth: number, draggedWidth: number): 1 | 2
```

This is the shape after the fix round for M1 to M11; `dropAt` replaced the first version's `indexAt`. `Placed.column` is present only in masonry while every column shows. `Dragged` and `Drop.order` come with the round for L1 and L2: `ids` are the dragged cards that are in `placed` (none for something arriving from outside), and `span: 2` is given when exactly one card is dropped and it is two columns wide, with `middle`, the x of that card's middle as it is shown when let go (L4).

Where M1 to M11 were silent, the fix round chose (small, reported to the owner):

- A two-column photo remembers its left column, so one sitting in the last column stays put when a column is added and the new column starts empty (F13).
- A one-column masonry frame is never "too narrow": below one slot it still remembers column 0 and its contents run past the right edge.
- While too narrow, a frame still showing two or more columns gives a two-column photo two columns; with one showing, span is ignored.
- A drop into an empty column goes last in the stored order.
- A pointer exactly at the middle of a gap or of a card may go either way: the comparison is made in board coordinates, so which side wins can differ by a rounding error with where the frame sits.
- A remembered column that is not a whole number counts as none and the item is dealt.
- Only a frame narrower than one slot has a reach wider than itself.

What Step 8b does with it: pass each item's stored `column` in; store the `column` a place reports, in the same undo step, and leave the stored one alone when a place reports none (narrow frame); when the number of columns is lowered, or masonry is turned on from Freeform, remove every stored column first, pass none, and store what comes back (which is nothing while the frame is too narrow); when masonry is switched to from another layout, pass the stored columns; a duplicate copies its original's `column` and follows it in the order; call `dropAt` on the frame as it was arranged when the drag began, with the ids of the dragged cards (L1), and judge joining and leaving against that arrangement's reach; when it returns `order`, put the frame's other members into that order within the stack places they already hold, as Y16 does, in the same undo step (L2); keep the + of the Columns control off while one more column would not show (L3); take a side handle's column width from `columnWidth`; the Columns control shows the number set, not the number showing (Y41).

`arrange` with `layout: 'grid'` throws until Step 8c. The properties the seeded tests hold: places never overlap and are never closer than `LAYOUT_GAP`; every place lies between the frame's inside left and right edges; the order of places read by the layout's own rule is the order given; `arrange` is deterministic and idempotent (Y14); removing the last piece changes no other place in column and masonry, and only the last row in rows; `indexAt` at the centre of place `i` is `i` or `i + 1`, and inserting at the index it gives and arranging again puts the piece where the point was or beside it.

## Stopping rule

A step is done when the full gate passes on the merged commit (`lint`, `typecheck`, `test`, `build`, and `test:e2e` for a step the browser sees) and review reports nothing above low priority. The first reviewer uses the product: builds a real moodboard frame, switches it through the layouts, drags cards in, out and around, undoes and reloads. The second reads the code for a member moved twice, a frame gaining a member by being moved or resized, a save that can see a half-finished drag, and a board that drifts on reload. What remains is recorded under "Known limits" in the README.
