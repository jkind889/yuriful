# Agent canvas, Slice 1: operations

**Status:** built and reviewed, 3 December 2026, on branch `t3/canvas-ops-slice-1a`; not pushed or merged. The owner saw the rules on 2 December and settled rule 5 the same day: operations carry what was there before. The record of the reviews and the known limits are at the end. **Base:** `docs/agent-canvas-spec`. **Reads with:** [the specification](agent-canvas-spec.md) (section 4.1 and rule 3) and [the Spike 0 findings](agent-canvas-spike-0-findings.md) (S1).

## What changes for the person using the canvas

Nothing. No control, gesture, shortcut, save state or stored format changes, and a board saved by this build opens in the build before it.

What changes underneath: every time the board saves, the app also works out exactly what changed since the last save, as a short list of operations, and hands that list to the store with the save. Today's store, the browser's IndexedDB, throws the list away. The server store of Slice 2 will keep it; that list is what later gives the board a history, lets an agent's proposal be checked and applied, and says who touched what.

## Rules

### The operations

1. An operation is one of five things:
   - **add** a record: the whole record, and where it goes in its stack;
   - **remove** a record, by id;
   - **set** fields of a record: the fields given new values, and the fields taken away;
   - **restack** a record: where it now goes in its stack;
   - **board**: a new title or a new appearance.
2. Frames, items (images and texts) and wires are three separate stacks, as they are stored today. Every add, remove, set and restack says which stack it acts on.
3. A place in a stack is named by a neighbour, never by a number: "directly in front of the record with this id", or "at the back". An operation therefore means the same thing to anyone who knows only the ids it names.
4. A set replaces a field's whole value. A value with parts (a text's formatting spans, its blocks, an image's crop) is replaced whole, never patched inside.
5. Every operation also carries what was there before: a remove carries the record it removed, a set carries the old values of the fields it changed (or that a field was absent), a restack carries the old place, a board operation the old title or appearance. A list of operations can therefore be turned around: applying the reversed list to the board after gives the board before.
6. The view (pan and zoom) is never an operation.

### Working out a list of operations

7. For any two boards, the list is worked out from the boards alone and is always the same for the same two boards.
8. Applying the list to the first board gives exactly the second, by the editor's own test of equality (`sceneEqual`), with the same title and appearance.
9. Applying the reversed list to the second board gives exactly the first.
10. Two boards that are equal give an empty list.
11. A change costs what it changes. Moving one item is one set of its position. Bringing one item to the front is one restack, whatever the size of the board. Nothing is rewritten for records that did not change.
12. A record whose id is in both boards is never removed and added again; it is set or restacked.

### Applying a list of operations

13. A list is applied whole or not at all.
14. A list is refused, and nothing changes, when any of its operations: names a record that is not there; adds an id that is taken; names a neighbour that is not there; or carries a "before" that does not match the board.
15. A list is also refused when the board it would give is not one the app would store and read back exactly as it is: an item owned by a frame that does not exist, a caption of an image that does not exist, a wire to a frame that does not exist, a value outside its limits, a text whose words and blocks disagree. The check is the existing loader (`parseDoc`), not a second copy of its rules.
16. A refusal names the first operation at fault and says why, in words a person could read. When the fault is in the board the list would give and not in one operation (rule 15), it names the record that would not read back.

### When the board saves

17. Each save that succeeds produces one entry: the list of operations from the board as last saved to the board now saved; that you made it; the time; and the revision it was made against.
18. Applying an entry's list to the previously saved board gives exactly the board that was stored, as it reads back from storage.
19. A save that fails produces no entry. The next save that succeeds covers everything since the last successful one. No change is ever missing from the entries, and none appears twice.
20. A save that is refused because another tab changed the board produces no entry, and the tab stops saving as it does today.
21. An entry holds exactly what the save holds. A drag, resize or crop still in progress is not in it; words typed so far in a text being edited are.
22. Undo and redo are changes like any other: the entry records what became different on the board.
23. A save in which only the view changed still happens as today and produces no entry. Loading a board produces no entry.
24. The first save of a new board produces an entry that adds everything on it.
25. A change to the title or the appearance alone produces an entry with one board operation.
26. Working out an entry can never stop, delay beyond notice, or fail a save. If it cannot be worked out, the board saves as today and the change is folded into the next entry.
27. The entry travels with the save, in the same call to the store, so that a store which keeps entries can write board and entry together. The IndexedDB store ignores it: nothing new is stored, the stored board is byte for byte what it is today, and no database version changes.

## Not in this slice

Keeping the entries anywhere; naming devices; an agent's proposal; applying operations inside the editor; anything a person can see. Rules 13 to 16 are built and tested as pure functions only, ready for Slices 2 and 7.

## The grids

### Records against changes (rules 7 to 12)

Every row is exercised for every kind of record it applies to: a frame, an image, a text in the compact form, a text with `blocks`, a caption, a wire.

| Change | Expected operations |
| --- | --- |
| Create | one add, with its place |
| Delete an item | one remove |
| Delete an image that has a caption | removes for both |
| Delete a frame that owns items, has wires and is linked from texts | remove the frame and its wires; a set on each former member (owner taken away) and on each text that linked to it |
| Move, resize, turn | one set of the fields that changed |
| Move a frame with its members | one set per record that moved |
| Bring forward, send back, to front, to back; drag in the layer list | one restack |
| Change words; change formatting; compact form to `blocks` and back | one set (`text` with `spans`, `headings` or `blocks` as they changed; fields that went away are taken away) |
| Lock, unlock; crop, change a crop, remove a crop; paper on and off; fixed height on and off | one set; a field that returns to its default is taken away, never set to `false` or `undefined` |
| Join a frame, leave a frame | one set of the owner |
| Attach, detach, move a caption | one set on the caption |
| Rename a frame; arrowhead on a wire; flip a wire | one set |
| Duplicate; paste | adds |
| Title; appearance | one board operation |

### Saves against entries (rules 17 to 27)

| The save | Entry |
| --- | --- |
| Succeeds after one or more undo steps | one entry covering them all |
| Succeeds while a text is being edited | one entry with the words so far |
| Runs while a drag, resize or crop is in progress | holds the board from before it |
| Fails (storage error), then Retry succeeds | no entry for the failure; one for the retry, covering everything |
| Fails because the board cannot be stored (a text too long) | no entry; the next good save covers everything |
| Refused: board changed in another tab, or taken over by a newer build | no entry; saving stays off |
| Refused: an image has no stored bytes; storage busy | no entry; the next good save covers everything |
| Something changes while a save is in flight | that save's entry holds what it saved; the following save's entry holds the rest |
| The editor is disposed while a save is in flight | that save finishes with its entry; nothing after |
| Only the view changed | save as today, no entry |
| First save of a new board | one entry adding everything |
| Undo straight after a save, then save | one entry that reverses the first |
| Board loaded, nothing changed | no save, no entry |
| Working out the entry throws | save as today, no entry; the next entry covers it |

New surfaces: none.

## How it is built

- **`src/model/ops.ts`** (new, pure): the operation types; `diffBoards`; `applyOps`; `applyOpsChecked`; `invertOps`. The spike's `spike/lane-a/ops.ts` on branch `t3/canvas-ops-markdown-spike` is the starting point: it passed the round trip on 1,380 recorded pairs and 8,000 random steps, and found the least restacking with a longest-increasing-run search. It lacks the "before" values, the board operation and the inverse.
- **`src/persistence/boardStore.ts`**: `save` takes an optional entry as its last argument. The IndexedDB store ignores it.
- **`src/persistence/autosave.ts`**: holds the board as last saved (given at `markLoaded`, replaced after each successful save), works out the entry in `run` from the one `getDoc()` result that is saved, and passes it with the save.
- **`src/editor/Editor.ts`**: gives the loaded board to `markLoaded`. No other change.
- **Reused, not rewritten:** `sceneEqual`, `valuesEqual`, `parseDoc`, `serializeDoc`, the `BoardStore` interface, the save state machine.

## The interface of `src/model/ops.ts`

Fixed here so that the implementation and the tests of the rules can be written apart. A change to it comes back to the coordinator first.

```ts
import type { BoardAppearance } from './appearance.ts'
import type { BoardDoc, FrameRecord, FrameWireRecord, ObjectRecord } from './types.ts'

/** What operations act on: everything on the board except the view. A `BoardDoc` is one. */
export type BoardState = Pick<BoardDoc, 'frames' | 'objects' | 'wires' | 'title' | 'appearance'>

export type OpStack = 'frame' | 'object' | 'wire'
export type OpRecord = FrameRecord | ObjectRecord | FrameWireRecord
/** A place in a stack: the id of the record directly behind, or null for the back. */
export type OpPlace = string | null
/** Field values: `set` gives values, `unset` names fields that are absent. */
export interface OpFields {
  set?: Record<string, unknown>
  unset?: string[]
}

export type Op =
  | { op: 'add'; stack: OpStack; record: OpRecord; after: OpPlace }
  | { op: 'remove'; stack: OpStack; id: string; was: { record: OpRecord; after: OpPlace } }
  | ({ op: 'set'; stack: OpStack; id: string; was: OpFields } & OpFields)
  | { op: 'restack'; stack: OpStack; id: string; after: OpPlace; was: { after: OpPlace } }
  | { op: 'board'; title?: { to: string; was: string }; appearance?: { to: BoardAppearance | null; was: BoardAppearance | null } }

/** Rules 7 to 12. Never changes its arguments. */
export function diffBoards(a: BoardState, b: BoardState): Op[]

/** Thrown by `applyOps`: `index` is the operation at fault, `message` says why. */
export class OpError extends Error {
  readonly index: number
}

/** Rules 13 and 14. Returns a new board; never changes `board`. Throws `OpError`. */
export function applyOps(board: BoardState, ops: readonly Op[]): BoardState

export type ApplyResult =
  | { ok: true; board: BoardState }
  /** `index` is null when the fault is in the resulting board (rule 15); `recordId` is then the record that would not read back, when one can be named. */
  | { ok: false; index: number | null; recordId?: string; reason: string }

/** Rules 13 to 16. Never throws for a bad list. */
export function applyOpsChecked(board: BoardState, ops: readonly Op[]): ApplyResult

/** Rules 5 and 9: `applyOps(b, invertOps(diffBoards(a, b)))` equals `a`. */
export function invertOps(ops: readonly Op[]): Op[]
```

- Every `was` describes the board at the moment its operation applies, after the operations before it in the list. That is what makes the reversed list apply cleanly.
- A `set` on fields: `was.set` holds the old value of every field that had one, `was.unset` names every field that was absent. Applying `was` as a set restores the record.
- `appearance: null` means the board has no stored appearance.
- A record keeps its stack. An item that changes between image and text under one id is the one case where a record is removed and added again; rule 12 covers every other.
- Known limit: an id that is a frame on one board and an item on the other is a remove and an add, though rule 12 names only the image-and-text case. The app never reuses an id across stacks, and both directions replay.
- Known limit: when two neighbours swap places, either one may be the record named in the restack. A later "who touched this item" must not read that as a fact about which of the two the person moved.
- Known limit: "never throws for a bad list" holds for every value that can come out of `JSON.parse`, which is how a list arrives from a file or an agent. A list built in code from values JSON cannot hold (a property that throws when read, a proxy) can still throw.
- The entry of rule 17 is not defined here. It names a revision, which belongs to `src/persistence/`, and comes with Slice 1b.

## The interface of the save path (Slice 1b)

```ts
// src/persistence/boardStore.ts
import type { Op } from '../model/ops.ts'

/** What one successful save changed: rule 17. */
export interface OpEntry {
  /** From the board at `base` to the board this save stores. Never empty: a save that changed nothing but the view carries no entry. */
  ops: Op[]
  /** Who made the change. Only the person at this device for now; Slice 2 names devices and Slice 7 agents. */
  author: { kind: 'person' }
  /** When the save started, in milliseconds since the epoch. */
  at: number
  /** The revision of the board the list starts from. */
  base: RevisionToken
}

export interface BoardStore {
  save(doc: BoardDoc, expected: RevisionToken, bytes: AssetBytes, entry?: OpEntry): Promise<RevisionToken>
  // load and pruneAssets unchanged
}
```

```ts
// src/persistence/autosave.ts
/** `board` is what `token` holds: the loaded board, or nothing for `ABSENT`. */
markLoaded(token: RevisionToken, board?: BoardState): void
```

- **The board the next entry starts from.** The saver keeps one pair: a board and the revision that holds it. It starts as what `markLoaded` was given. For `ABSENT` it is the empty board with the default title, `{ title: DEFAULT_TITLE, frames: [], objects: [] }`, so the first save's entry adds everything on the board, and names the title only if it was changed.
- **Each save.** `run` takes one board from `getDoc()`, works out `diffBoards(pair.board, thatBoard)`, and saves that same board. If the list is not empty it passes `{ ops, author, at, base: pair.revision }` with the save. When the save succeeds the pair becomes that board and the revision the store returned. When it fails or is refused, the pair does not move (rules 19 and 20).
- **When the list cannot be worked out** (rule 26), the save goes ahead with no entry, and the pair does not move either. The next entry then starts from the same board and names the same `base`: it covers both saves' changes, and no change is missing from the entries. Rule 17's "the revision it was made against" therefore means the revision of the board the list starts from. That is the revision just before the save in every case but this one.
- **Boards are compared as the editor holds them**, not as they would read back from storage. The two are the same for every board the editor produces, and the fake store's check (test 3 below) is what proves it on every editor test. Slice 1b measures what it would cost to compare the read-back form instead and reports the numbers; it does not build that.
- **`Editor.init`** gives `markLoaded` the loaded board. Its save that promotes an old stored board to the newest format before the board is shown changes nothing on the board, so it carries no entry.
- **The IndexedDB store** accepts the fourth argument and ignores it (rule 27).

## Tests of the rules, built first

1. **Round trip and inverse (rules 7 to 12):** over every pair of consecutive scenes in the frozen references and over seeded random edit sequences covering every row of the first grid, swept over 200 seeds before any reviewer starts. Sizes for rule 11 are asserted as counts of operations, not bytes.
2. **Refusals (rules 13 to 16):** one test per reason, each showing that nothing changed.
3. **The store invariant (rules 17 to 27):** the fake store used by the editor's unit tests checks, on every save, that applying the entry to the board it last stored gives the board it is now given, as `parseDoc` reads it. Every existing editor test then proves rule 18 on its own script, at no cost to that test.
4. **One test per row of the second grid** in `autosave.test.ts`.
5. **Nothing stored changes (rule 27):** the existing `boardStore.test.ts` and `hydrate.test.ts` pass unchanged, and one new test compares the stored row with and without an entry.

Every new test is shown to fail once, by breaking the code it covers.

## Slices and review

- **1a: the pure functions** (`ops.ts` and tests 1 and 2). No app code calls them yet.
- **1b: the save path** (tests 3 to 5). Starts only when 1a's review is settled.

Each is one commit, under about 1,500 lines. In 1a the implementation is written by Claude Opus 5.5 on high and the tests of the rules by Gemini 4 Neon on high, each in its own checkout and from this document alone, so that the tests are not shaped by the code they test. The coordinator merges the two and runs the checks on the merged commit. After each commit an independent reviewer (GPT-6.2 Sol on xhigh, in its own copy) reviews the commit against these rules and the neighbouring code. Nothing here is visible to a person, so the first reviewer cannot use the product as a person would; it checks instead that each numbered rule has a test that can fail, and walks the lifecycle list of the engineering reference (interrupted gestures, saves in flight, another tab, every way of leaving a text edit, undo and redo straight afterwards).

**Checks:** the full gate on each commit: `npm run lint && npm run typecheck && npm test && npm run build`, then `npm run test:e2e`. The browser tests must pass unchanged; a changed browser test is a finding.

**Done when** a review reports no fault a person would meet in ordinary use, and nothing that loses work, crashes or leaves a board unsavable. Findings are labelled A or B; A is fixed and re-reviewed, B is dismissed with a reason and recorded as a known limit where it is worth a sentence.

## Decisions for the owner in this slice

None that changes what a person sees. One choice is recorded here because it is costly to change once Slice 2 stores entries: rule 5, that every operation carries what was there before. It roughly doubles the size of an entry for a text change. It is what lets history step backward and an agent's run be taken back without replaying the board from its beginning.

## How it was built and reviewed

Implementation by Claude Opus 5.5 (high). The tests of the rules for each half were written by Gemini 4 Neon (high) from this document alone, without sight of the implementation, and passed on the first merge both times. Reviews by GPT-6.2 Sol (xhigh), each in its own copy of the commit.

| Commit | What | Review |
| --- | --- | --- |
| `4e21db35` | 1a: the operations | One A: a bad list could throw instead of being refused. Two B test gaps. One B dismissed (an id reused across stacks). |
| `be24096d` | 1a fix | One A: a list naming a field `__proto__` was accepted. One B test gap. Two B dismissed (values JSON cannot hold). |
| `da7d06b0` | 1a second fix | No A. One B test gap, closed in `7a6fb80e`. |
| `7a6fb80e` | 1b: the save path | No A. Six B, all dismissed below. |

Checks on `7a6fb80e`, run by the coordinator: lint and typecheck clean; `npm test` 74 files, 1,974 tests passed; build passed; browser tests 746 passed and 1 failed. The failure, `e2e/interleaving.spec.ts:833`, fails the same way on `origin/main`: the wire tool's button, added to the toolbar in `9fe1aa3c`, covers the handle the test drags.

## Known limits of the save path

- Working out a list compares every record. For a board the editor holds, unchanged formatting is the same object and costs nothing. Measured in Chromium by the reviewer: one move on 500 items, 0.4 ms; fifty texts of 2,500 formatted runs each whose formatting all changes in one save, 34 ms before the write. Nothing limits that today.
- An entry's time is read after the board is read and compared, not before. The difference is the comparison's own time.
- The test store (`SpyStore`) checks each entry against the board at the entry's own `base`, so it would accept an entry that repeats an earlier change from an older base. The saver's own tests pin the right base. A save still held open when its test ends can report its fault under the next test, or not at all.
- The test store keeps a seeded board as the test wrote it. A seeded board the loader would tidy (a title of spaces only) is compared untidied.
- `markLoaded` given a stored revision and no board produces no entries, rather than wrong ones. The editor always gives the board.
- In the reviewer's own full browser run, on four workers through a linked `node_modules`, three more tests failed (`interleaving.spec.ts:538` and `:854`, `text.spec.ts:543`). Each passed alone on this commit and on its parent, passed 15 of 15 when the coordinator repeated them, and passed in the coordinator's full run. Read as load on that run, not as this change; not otherwise explained.
