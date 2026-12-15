# An example of a short plan

Use this example when helpful. [Project guidance](../AGENTS.md#planning-and-references) governs planning. Existing plans still record approved product behaviour.

## Example · Move a frame and its contents

**Goal.** Reposition a spread without disturbing loose references nearby.

**Constraints.** Follow the [frame rules](expected-behavior.md). Ownership is stored. A loose photo can overlap a frame without belonging to it.

**Acceptance.** Drag a frame containing a note across a loose photo. The note moves once and the photo stays put. Undo restores the spread. Redo and reload preserve the move. Cancelling the drag leaves the saved board alone.

## Turning a plan into a brief

Link the relevant decision, name the files the implementer owns and identify the check that would catch the main failure. Here, dragging the frame and its selected note together in Chromium catches a double move the fake canvas can miss.

A before-and-after example can resolve an ambiguous interaction. A table can help when inputs genuinely interact. For a storage change, spell out what an older board contains, how to reopen it and what happens if a write stops halfway. Include only what helps someone decide, implement or verify the change.
