# Slice 10 · Pins and requests

Point to an image detail and leave a question where the next agent can find it. Follow [rules 71–75, R1, R2 and D7](agent-canvas-spec.md).

- Mark a region, then move, rotate, resize, crop and reopen the picture. The pin stays with its pixels, opens on the nearest edge when cropped out and follows deletion and Undo. Reading the image returns the original detail with the note.
- Place a request on a frame, a selection or a picture region. One line goes to the shared bounds of the surviving selection, or to the marked region. Keep the card if the target disappears.
- Mars chose to keep requests and replies together beside the board. Moving or deleting a card is separate from board Undo. Renaming keeps conversations. A duplicate starts without them.
- List, claim and answer from a connected agent. Show the agent and time, link proposed changes for separate approval, and let the agent ask a multiple-choice question and retrieve the person's reply.

```text
  ┌─ selection ─────┐            ┌─ Request ────────────┐
  │ [photo]  [note] ├────────────┤ Find a similar grain │
  └─────────────────┘            └──────────────────────┘
```

Check in temporary folders and Chromium, including interrupted gestures, competing claims, rename, reload, duplicate and a proposal arriving during an edit. Review the integrated slice.
