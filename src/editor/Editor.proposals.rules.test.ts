/**
 * Editor rules for pending proposals: fetching, live status, resolution, non-interruption,
 * isolation and `.pending-layer` marks (Step 7c, Slice 7 plan: A25, A36 to A38, T6, T18, T19,
 * T29 to T32, T37, T38).
 *
 * Where the fake Fabric cannot prove real screen positions, real pointer hit-testing or real
 * rendered bitmaps, those rules are covered in `e2e/pendingLayer.spec.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveItems } from '../model/proposals/index.ts'
import type { BoardState } from '../model/ops.ts'
import { innerText, paperPad } from '../model/paper.ts'
import type { TextRecord } from '../model/types.ts'
import { VaultUnreachableError } from '../persistence/boardStore.ts'
import { BOARD_CLIPBOARD_TYPE, decodeBoardClipboard } from './boardClipboard.ts'
import type { Editor } from './Editor.ts'
import {
  BOARD_FILE,
  INSERT_ASSET,
  INSERT_FILE,
  LINER_NOTE,
  LINER_NOTE_WORDS,
  OTHER_BOARD_FILE,
  PRESSING_NOTE,
  PRESSING_NOTE_WORDS,
  buildProposal,
  makeMoodboardDoc,
  setupProposalEditor,
} from './Editor.proposals.testkit.ts'
import { canvasOf, dragBy, press, release, scaleBy, tick } from './testing/drive.ts'
import { insertText, startEditing } from './testing/editing.ts'
import { stubTextLayout } from './testing/fakes.ts'

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

let host: HTMLDivElement
const editors: Editor[] = []
let restoreLayout = () => {}

beforeEach(() => {
  restoreLayout = stubTextLayout()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  host = document.createElement('div')
  document.body.appendChild(host)
})

afterEach(() => {
  restoreLayout()
  editors.splice(0).forEach((e) => e.dispose())
  host.remove()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function open(opts: Parameters<typeof setupProposalEditor>[1] = {}) {
  const env = await setupProposalEditor(host, opts)
  editors.push(env.editor)
  return env
}

describe('T29: only a board kept in a folder has proposals', () => {
  it('T29: without a ProposalsApi (browser storage), makes no asks, pendingProposals is empty and no .pending-layer exists', async () => {
    const { editor, fakeProposals } = await open({ withProposalsApi: false })

    expect(fakeProposals.listCalls).toHaveLength(0)
    expect(editor.pendingProposals()).toEqual([])
    expect(host.querySelector('.pending-layer')).toBeNull()

    // Live notifications and decision methods are safe no-ops.
    editor.proposalsChanged(BOARD_FILE)
    await tick()
    expect(editor.pendingProposals()).toEqual([])
    expect(await editor.acceptProposal('prop-1')).toEqual({ applied: [], notApplied: [] })
    expect(await editor.rejectProposal('prop-1')).toEqual({ applied: [], notApplied: [] })
  })

  it('T29, T30: on a new vault board with no file yet (boardFile() is null), makes no list asks and pendingProposals is empty', async () => {
    const { editor, fakeProposals } = await open({ boardFile: null })

    expect(fakeProposals.listCalls).toHaveLength(0)
    expect(editor.pendingProposals()).toEqual([])
    editor.proposalsChanged(BOARD_FILE)
    await tick()
    expect(fakeProposals.listCalls).toHaveLength(0)
  })
})

describe('T30: when the tab asks, ordering, out-of-order answers and failures', () => {
  it('T30: asks once after load (never before), refreshes on proposalsChanged for its own file only, and after its own decision is answered', async () => {
    const doc = makeMoodboardDoc()
    const p1 = buildProposal(doc, [{ kind: 'add-text', words: 'Check spine typography', place: { below: 'im-cover' } }], { id: 'p-1', at: 1000 })
    const env = await open({ doc, proposals: [p1], holdLoad: true })

    // Before load finishes: no asks yet.
    expect(env.fakeProposals.listCalls).toHaveLength(0)
    expect(env.editor.pendingProposals()).toEqual([])

    env.store.releaseLoad()
    await env.initPromise
    await tick()
    expect(env.fakeProposals.listCalls).toHaveLength(1)
    expect(env.fakeProposals.listCalls[0]!.boardFile).toBe(BOARD_FILE)
    expect(env.editor.pendingProposals().map((p) => p.proposal.id)).toEqual(['p-1'])

    // Notification for another board file: ignored.
    env.editor.proposalsChanged(OTHER_BOARD_FILE)
    await tick()
    expect(env.fakeProposals.listCalls).toHaveLength(1)

    // Notification for this board's file: asks again and shows new proposal oldest-first.
    const p2 = buildProposal(doc, [{ kind: 'add-frame', title: 'Back cover' }], { id: 'p-2', at: 2000 })
    env.fakeProposals.proposals = [p1, p2]
    env.editor.proposalsChanged(BOARD_FILE)
    await tick()
    expect(env.fakeProposals.listCalls).toHaveLength(2)
    expect(env.editor.pendingProposals().map((p) => p.proposal.id)).toEqual(['p-1', 'p-2'])

    // After a decision is answered, asks again.
    await env.editor.rejectProposal('p-1', [1])
    await tick()
    expect(env.fakeProposals.listCalls).toHaveLength(3)
    expect(env.editor.pendingProposals().map((p) => p.proposal.id)).toEqual(['p-2'])
  })

  it('T30: when two list answers arrive out of order, the last asked wins', async () => {
    const doc = makeMoodboardDoc()
    const pOld = buildProposal(doc, [{ kind: 'add-text', words: 'Older suggestion' }], { id: 'p-old', at: 1000 })
    const pNew = buildProposal(doc, [{ kind: 'add-text', words: 'Newer suggestion' }], { id: 'p-new', at: 2000 })
    const env = await open({ doc, proposals: [] })

    const first = env.fakeProposals.enqueueListDeferred()
    const second = env.fakeProposals.enqueueListDeferred()

    env.editor.proposalsChanged(BOARD_FILE)
    env.editor.proposalsChanged(BOARD_FILE)
    expect(env.fakeProposals.listCalls).toHaveLength(3)

    // Second (newer) ask answers first.
    second.resolve({ ok: true, proposals: [pNew], images: [] })
    await tick()
    expect(env.editor.pendingProposals().map((p) => p.proposal.id)).toEqual(['p-new'])

    // First (stale) ask answers later: must NOT overwrite the newer result.
    first.resolve({ ok: true, proposals: [pOld], images: [] })
    await tick()
    expect(env.editor.pendingProposals().map((p) => p.proposal.id)).toEqual(['p-new'])
  })

  it('T30: a failed ask (network error or server refusal) keeps what the tab already had', async () => {
    const doc = makeMoodboardDoc()
    const p1 = buildProposal(doc, [{ kind: 'add-text', words: 'Keep me on failure' }], { id: 'p-keep' })
    const env = await open({ doc, proposals: [p1] })
    const before = env.editor.pendingProposals()
    expect(before.map((p) => p.proposal.id)).toEqual(['p-keep'])

    // Network rejection keeps the list.
    env.fakeProposals.enqueueList(() => Promise.reject(new VaultUnreachableError()))
    env.editor.proposalsChanged(BOARD_FILE)
    await tick()
    expect(env.editor.pendingProposals().map((p) => p.proposal.id)).toEqual(['p-keep'])

    // Refusal answer (busy) keeps the list too.
    env.fakeProposals.enqueueList(() => Promise.resolve({ ok: false, error: 'busy', detail: 'Board is busy.' }))
    env.editor.proposalsChanged(BOARD_FILE)
    await tick()
    expect(env.editor.pendingProposals().map((p) => p.proposal.id)).toEqual(['p-keep'])
  })

  it('T30: pendingProposals keeps the same array reference until something changes and notifies subscribe listeners when it does', async () => {
    const doc = makeMoodboardDoc()
    const p1 = buildProposal(doc, [{ kind: 'add-text', words: 'Stable reference check' }], { id: 'p-ref' })
    const env = await open({ doc, proposals: [p1] })
    const snap1 = env.editor.pendingProposals()
    expect(env.editor.pendingProposals()).toBe(snap1)

    const listener = vi.fn()
    env.editor.subscribe(listener)

    // Arrival of a second proposal changes the snapshot reference and notifies listeners.
    const p2 = buildProposal(doc, [{ kind: 'add-frame', title: 'Insert' }], { id: 'p-ref-2' })
    env.fakeProposals.proposals = [p1, p2]
    env.editor.proposalsChanged(BOARD_FILE)
    await tick()

    expect(listener).toHaveBeenCalled()
    expect(env.editor.pendingProposals()).not.toBe(snap1)
    expect(env.editor.pendingProposals().map((p) => p.proposal.id)).toEqual(['p-ref', 'p-ref-2'])
  })
})

describe('T31, A7, A8, A9, A25, T6, T18, T19: live status and independent resolution', () => {
  it('T31, A7: unsaved move, resize, reword, lock and delete put matching rows out of date while unaffected groups stay pending', async () => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(
      doc,
      [
        { kind: 'move', items: ['tx-loose'], place: { in: 'f-notes' } },
        { kind: 'resize', item: 'im-back', times: 1.5 },
        { kind: 'words', item: 'tx-notes', words: 'Pressing notes\nUpdated sleeve weight' },
        { kind: 'delete', item: 'im-cover' },
        { kind: 'add-text', words: 'Below loose card', place: { below: 'tx-loose' } },
      ],
      { id: 'p-live' },
    )
    const env = await open({ doc, proposals: [p] })
    const row = (n: number) => env.editor.pendingProposals()[0]!.rows.find((r) => r.n === n)!

    for (const n of [1, 2, 3, 4, 5]) {
      expect(row(n).status.state, `row ${n} starts pending`).toBe('pending')
      expect(row(n).resolved, `row ${n} starts resolved`).toBeDefined()
    }

    // 1. Unsaved move of tx-loose: row 1 (move tx-loose) goes out of date with resolved absent (T40);
    // row 5 (add-text below tx-loose) stays pending and follows.
    // T12, T18: while row 1 is pending, the layer draws every pending row together, so row 5 sits below
    // tx-loose where row 1 moves it; once row 1 is out of date, row 5 sits below tx-loose where it now is.
    const beforeBelow = row(5).resolved
    const beforeMove = row(1).resolved
    const tMove = press(env.canvas, env.obj('tx-loose'))
    dragBy(env.canvas, tMove, 80, 40)
    release(env.canvas, tMove)
    await tick()
    expect(env.store.saves).toHaveLength(0) // still unsaved
    expect(row(1).status).toMatchObject({ state: 'out-of-date', why: expect.stringContaining('was moved since.') })
    expect(row(1).resolved).toBeUndefined()
    expect(row(5).status.state).toBe('pending')
    const afterBelow = row(5).resolved
    expect(afterBelow?.kind).toBe('add-text')
    expect(beforeBelow?.kind).toBe('add-text')
    expect(beforeMove?.kind).toBe('move')
    if (afterBelow?.kind === 'add-text' && beforeBelow?.kind === 'add-text' && beforeMove?.kind === 'move') {
      expect(beforeBelow.box.left).toBe(beforeMove.moves[0]!.box.left)
      const looseNow = env.getDoc().objects.find((o) => o.id === 'tx-loose')!
      expect(looseNow.left).toBe(40 + 80)
      expect(afterBelow.box.left).toBe(looseNow.left)
    }

    // 2. Unsaved resize of im-back: row 2 goes out of date with resolved absent (T40).
    const tScale = press(env.canvas, env.obj('im-back'), { action: 'scale', corner: 'br' })
    scaleBy(env.canvas, tScale, 1.25)
    release(env.canvas, tScale)
    await tick()
    expect(row(2).status).toMatchObject({ state: 'out-of-date', why: expect.stringContaining('was resized since.') })
    expect(row(2).resolved).toBeUndefined()

    // 3. Unsaved reword of tx-notes: row 3 goes out of date with `yours` and resolved absent (T40).
    env.select('tx-notes')
    startEditing(env.editor, env.obj('tx-notes'), 'end')
    insertText(env.editor, ' — 350gsm')
    const editedRoot = (env.editor as unknown as { text: { editedRoot(): HTMLElement | null } }).text.editedRoot()!
    editedRoot.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await tick()
    const r3Status = row(3).status
    expect(r3Status).toMatchObject({ state: 'out-of-date', why: expect.stringContaining('was edited since.') })
    expect(r3Status.state === 'out-of-date' ? r3Status.yours : '').toContain('350gsm')
    expect(row(3).resolved).toBeUndefined()

    // 4. Deleting im-cover: row 4 goes out of date ("is gone.") and has NO resolved item (nothing to draw).
    env.select('im-cover')
    env.editor.deleteSelection()
    await tick()
    expect(row(4).status).toMatchObject({ state: 'out-of-date', why: expect.stringContaining('is gone.') })
    expect(row(4).resolved).toBeUndefined()

    // 5. Deleting tx-loose: row 5 (addition placed below tx-loose) falls back (A9) and stays pending with a note.
    env.select('tx-loose')
    env.editor.deleteSelection()
    await tick()
    expect(row(5).status).toMatchObject({
      state: 'pending',
      note: expect.stringContaining('goes beside everything else.'),
    })
    expect(row(5).resolved).toBeDefined()
  })

  it('T31, A8: locking a target puts a pending row out of date; unlocking or undoing brings it back to pending', async () => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(doc, [{ kind: 'words', item: 'tx-loose', words: 'Heavy matte stock' }], { id: 'p-lock' })
    const env = await open({ doc, proposals: [p] })
    const row = () => env.editor.pendingProposals()[0]!.rows[0]!

    expect(row().status.state).toBe('pending')
    env.select('tx-loose')
    env.editor.setSelectionLocked(true)
    await tick()
    expect(row().status).toMatchObject({ state: 'out-of-date', why: expect.stringContaining('was locked since.') })

    env.editor.undo()
    await tick()
    expect(row().status.state).toBe('pending')
    expect(row().resolved).toBeDefined()
  })

  it('T31, T6, T18, T19: resolves with the tab sizer, uses note words for a note card addition, and reflects end-of-proposal positions', async () => {
    const doc = makeMoodboardDoc()
    // Row 1 adds a note card of LINER_NOTE (N4: one the board does not show yet) inside f-notes; row 2 moves f-notes right/down beside f-sleeves -> T18 moves row 1 with f-notes.
    const p = buildProposal(
      doc,
      [
        { kind: 'add-text', note: LINER_NOTE, place: { in: 'f-notes' } },
        { kind: 'move', items: ['f-notes'], place: { below: 'f-sleeves' } },
      ],
      { id: 'p-t18' },
    )
    const env = await open({ doc, proposals: [p] })
    const rows = env.editor.pendingProposals()[0]!.rows
    const r1 = rows.find((r) => r.n === 1)!.resolved
    const r2 = rows.find((r) => r.n === 2)!.resolved
    expect(r1?.kind).toBe('add-text')
    expect(r2?.kind).toBe('move')
    if (r1?.kind === 'add-text' && r2?.kind === 'move') {
      // T6: the added note card carries the note's words and was measured by the tab's sizer.
      expect(r1.record.noteFile).toBe(LINER_NOTE)
      expect(r1.record.text).toContain('Side A opens softly.')
      expect(r1.box.bottom - r1.box.top).toBeGreaterThan(0)
      // T18: the added card's resolved box sits inside f-notes at f-notes's moved destination, not its old top (0).
      const movedFrame = r2.moves[0]!.box
      expect(r1.box.top).toBeGreaterThanOrEqual(movedFrame.top)
      expect(r1.box.left).toBeGreaterThanOrEqual(movedFrame.left)
    }
  })

  it('T31, A25: a later proposal keeps clear of what an earlier one still waits to add', async () => {
    const doc = makeMoodboardDoc()
    const p1 = buildProposal(doc, [{ kind: 'add-text', words: 'Option A', place: { below: 'tx-loose' } }], { id: 'p-a', at: 1000 })
    const p2 = buildProposal(doc, [{ kind: 'add-text', words: 'Option B', place: { below: 'tx-loose' } }], { id: 'p-b', at: 2000 })
    const env = await open({ doc, proposals: [p1, p2] })

    const list = env.editor.pendingProposals()
    expect(list).toHaveLength(2)
    const rA = list[0]!.rows[0]!.resolved
    const rB = list[1]!.rows[0]!.resolved
    expect(rA?.kind).toBe('add-text')
    expect(rB?.kind).toBe('add-text')
    if (rA?.kind === 'add-text' && rB?.kind === 'add-text') {
      // Both ask for the place below tx-loose. The later one lands under the earlier one.
      expect(rA.box.left).toBe(rB.box.left)
      expect(rB.box.top).toBeGreaterThan(rA.box.bottom)
    }

    // Compare directly with model's resolveItems using the same sizer: the tab's `DomScene.measureRecord`
    // rule (A12: the words' height plus the paper's padding), and the board's texts carrying their drawn
    // height from that sizer (T19).
    const live = env.getDoc()
    const sizer = {
      textHeight: (draft: TextRecord) => env.measurer.measureHeight(document.createElement('div'), innerText(draft)) + 2 * paperPad(draft).y,
    }
    const objects = live.objects.map((o) => (o.type === 'text' && o.height === undefined ? { ...o, drawnHeight: sizer.textHeight(o) } : o))
    const boardState: BoardState = { title: live.title, frames: live.frames, objects, ...(live.wires && { wires: live.wires }) }
    const expected = resolveItems(p1.items, p1, boardState, sizer, () => 'tmp', (f) => (f === PRESSING_NOTE ? PRESSING_NOTE_WORDS : null))[0]
    if (rA?.kind === 'add-text' && expected?.kind === 'add-text') {
      expect(rA.box).toEqual(expected.box)
    }
  })

  it('T31, T19: a moved picture is placed and drawn at its own size, not a stand-in, though the editor keeps no original size on its records', async () => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(doc, [{ kind: 'move', items: ['im-back'], place: { below: 'tx-loose' } }], { id: 'p-move-picture' })
    const env = await open({ doc, proposals: [p] })
    // The editor's own records carry no original size: only a save adds it.
    expect(env.getDoc().objects.find((o) => o.id === 'im-back')).not.toHaveProperty('sourceWidth')
    const r = env.editor.pendingProposals()[0]!.rows[0]!.resolved
    expect(r?.kind).toBe('move')
    if (r?.kind === 'move') {
      // back-200x200.png, drawn at scale 1.
      expect(r.moves[0]!.box.right - r.moves[0]!.box.left).toBe(200)
      expect(r.moves[0]!.box.bottom - r.moves[0]!.box.top).toBe(200)
    }
  })

  it('T39: fetches each proposed image through proposals.image once on arrival, and draws a mark even when its file is gone', async () => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(
      doc,
      [
        { kind: 'add-image', file: 'insert.png', caption: 'Insert sheet' },
        { kind: 'add-image', file: 'missing.png' },
      ],
      {
        id: 'p-img-fetch',
        images: new Map([
          ['insert.png', { asset: INSERT_ASSET.id, width: 400, height: 300 }],
          ['missing.png', { asset: 'asset-missing', width: 200, height: 200 }],
        ]),
      },
    )
    const env = await open({ doc, proposals: [] })
    // asset-insert is served via images + image(); asset-missing has file null in list's images.
    env.fakeProposals.images.set('asset-missing', { file: null })
    env.fakeProposals.proposals = [p]
    env.editor.proposalsChanged(BOARD_FILE)
    await tick()

    // Fetched insert once via proposals.image(id, file), never tried to fetch null file.
    expect(env.fakeProposals.imageCalls).toEqual([{ id: INSERT_ASSET.id, file: INSERT_FILE }])
    expect(env.assets.get(INSERT_ASSET.id)).toBeDefined()
    expect(env.assets.bytes(INSERT_ASSET.id)).toEqual(INSERT_ASSET)
    // Both rows have marks (the missing one as an empty outline with its number).
    expect(env.markOf('p-img-fetch', 1)?.dataset.kind).toBe('add-image')
    expect(env.markOf('p-img-fetch', 1)?.textContent).toBe('1')
    expect(env.markOf('p-img-fetch', 2)?.dataset.kind).toBe('add-image')
    expect(env.markOf('p-img-fetch', 2)?.textContent).toBe('2')

    // Asking again does not fetch the already-cached image a second time.
    env.editor.proposalsChanged(BOARD_FILE)
    await tick()
    expect(env.fakeProposals.imageCalls).toHaveLength(1)
  })

  it('T42, T6: reads a note file not yet on the board when a proposal arrives, draws and sizes the row once the words arrive, and treats an unreadable note as missing', async () => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(
      doc,
      [{ kind: 'add-text', note: LINER_NOTE, place: { below: 'tx-loose' } }],
      { id: 'p-new-note' },
    )
    const env = await open({ doc, proposals: [] })
    // Hold the read of LINER_NOTE open before the proposal arrives.
    const readGate = env.fakeNotes.holdRead(LINER_NOTE)
    env.fakeProposals.proposals = [p]
    env.editor.proposalsChanged(BOARD_FILE)
    await tick()

    // The tab asked NoteApi.read for LINER_NOTE, and has NOT drawn the row yet while words are still loading.
    expect(env.fakeNotes.calls.some((c) => c.op === 'read' && c.args[0] === LINER_NOTE)).toBe(true)
    expect(env.markOf('p-new-note', 1)).toBeNull()

    // Once the read resolves with the file's words, the row is drawn and sized with LINER_NOTE_WORDS.
    readGate.resolve({ ok: true, path: LINER_NOTE, content: LINER_NOTE_WORDS, revision: 'r-liner', size: LINER_NOTE_WORDS.length, modifiedAt: 1000 })
    await tick()
    expect(env.markOf('p-new-note', 1)).not.toBeNull()
    const resolved = env.editor.pendingProposals()[0]!.rows[0]!.resolved
    expect(resolved?.kind).toBe('add-text')
    if (resolved?.kind === 'add-text') {
      expect(resolved.record.noteFile).toBe(LINER_NOTE)
      expect(resolved.record.text).toContain('Side A opens softly.')
      expect(resolved.record.text).toContain('Warm tape hiss on track two.')
      // Multi-line note measures taller than a single-line empty card.
      const singleLineHeight = env.measurer.measureHeight(document.createElement('div'), { ...resolved.record, text: '' })
      expect(resolved.box.bottom - resolved.box.top).toBeGreaterThan(singleLineHeight)
    }

    // A note file deleted after the proposal was made (not-found on read) resolves cleanly as a missing note without hanging.
    env.fakeNotes.put('Ephemeral.md', 'Vanished after proposal\n')
    const pVanished = buildProposal(doc, [{ kind: 'add-text', note: 'Ephemeral.md' }], { id: 'p-vanished-note', notes: env.fakeNotes })
    env.fakeNotes.files.delete('Ephemeral.md')
    env.fakeProposals.proposals = [pVanished]
    env.editor.proposalsChanged(BOARD_FILE)
    await tick()
    expect(env.editor.pendingProposals().map((x) => x.proposal.id)).toEqual(['p-vanished-note'])
    expect(env.markOf('p-vanished-note', 1)).not.toBeNull()
  })
})

describe('T32, A38: never interrupts a gesture, a text edit or a crop', () => {
  it('T32, A38: an arrival and an out-of-date transition during an unsettled drag show only when the drag ends', async () => {
    const doc = makeMoodboardDoc()
    const p1 = buildProposal(doc, [{ kind: 'move', items: ['tx-loose'], place: { in: 'f-notes' } }], { id: 'p-drag-1', at: 1000 })
    const p2 = buildProposal(doc, [{ kind: 'add-text', words: 'Arrived mid-drag' }], { id: 'p-drag-2', at: 2000 })
    const env = await open({ doc, proposals: [p1] })
    const listener = vi.fn()
    env.editor.subscribe(listener)

    // Begin dragging tx-loose (unsettled gesture).
    const t = press(env.canvas, env.obj('tx-loose'))
    dragBy(env.canvas, t, 90, 30)
    await tick()

    // While dragging, p2 arrives over the live link.
    env.fakeProposals.proposals = [p1, p2]
    env.editor.proposalsChanged(BOARD_FILE)
    await tick()
    listener.mockClear()

    // Neither p2 nor p1's out-of-date change is shown while the gesture is unsettled.
    expect(env.editor.pendingProposals().map((p) => p.proposal.id)).toEqual(['p-drag-1'])
    expect(env.editor.pendingProposals()[0]!.rows[0]!.status.state).toBe('pending')
    expect(env.markOf('p-drag-2', 1)).toBeNull()
    expect(env.markOf('p-drag-1', 1)?.dataset.state).toBe('pending')
    expect(listener).not.toHaveBeenCalled()

    // Ending the gesture reveals both and notifies subscribe listeners.
    release(env.canvas, t)
    await tick()
    expect(listener).toHaveBeenCalled()
    expect(env.editor.pendingProposals().map((p) => p.proposal.id)).toEqual(['p-drag-1', 'p-drag-2'])
    expect(env.editor.pendingProposals()[0]!.rows[0]!.status.state).toBe('out-of-date')
    expect(env.markOf('p-drag-2', 1)).not.toBeNull()
    expect(env.markOf('p-drag-1', 1)?.dataset.state).toBe('out-of-date')
  })

  it('T32, A38: an arrival and a row going out of date during a text edit show only when the edit ends', async () => {
    const doc = makeMoodboardDoc()
    const p1 = buildProposal(doc, [{ kind: 'words', item: 'tx-notes', words: 'Pressing notes\nEdited by agent' }], { id: 'p-edit-1', at: 1000 })
    const p2 = buildProposal(doc, [{ kind: 'add-frame', title: 'Arrived mid-edit' }], { id: 'p-edit-2', at: 2000 })
    const env = await open({ doc, proposals: [p1] })

    env.select('tx-notes')
    startEditing(env.editor, env.obj('tx-notes'), 'end')
    insertText(env.editor, ' — hand typed')
    await tick()

    const listener = vi.fn()
    env.editor.subscribe(listener)

    env.fakeProposals.proposals = [p1, p2]
    env.editor.proposalsChanged(BOARD_FILE)
    await tick()

    // Still editing: neither the arrival nor the out-of-date transition shows or notifies.
    expect(env.editor.getState().editingText).toBe(true)
    expect(env.editor.pendingProposals().map((p) => p.proposal.id)).toEqual(['p-edit-1'])
    expect(env.editor.pendingProposals()[0]!.rows[0]!.status.state).toBe('pending')
    expect(env.markOf('p-edit-2', 1)).toBeNull()
    expect(listener).not.toHaveBeenCalled()

    // Ending the edit reveals both and notifies.
    const editedRoot = (env.editor as unknown as { text: { editedRoot(): HTMLElement | null } }).text.editedRoot()!
    editedRoot.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await tick()
    expect(env.editor.getState().editingText).toBe(false)
    expect(listener).toHaveBeenCalled()
    expect(env.editor.pendingProposals().map((p) => p.proposal.id)).toEqual(['p-edit-1', 'p-edit-2'])
    expect(env.editor.pendingProposals()[0]!.rows[0]!.status.state).toBe('out-of-date')
    expect(env.markOf('p-edit-2', 1)).not.toBeNull()
  })

  it('T32, A38: an arrival and an out-of-date crop change during an open crop show only when crop ends', async () => {
    const doc = makeMoodboardDoc()
    const p1 = buildProposal(doc, [{ kind: 'resize', item: 'im-back', times: 1.5 }], { id: 'p-crop-1', at: 1000 })
    const p2 = buildProposal(doc, [{ kind: 'add-text', words: 'Arrived mid-crop' }], { id: 'p-crop-2', at: 2000 })
    const env = await open({ doc, proposals: [p1] })

    env.select('im-back')
    env.editor.startCrop()
    expect(env.editor.getState().cropping).toBe(true)

    const listener = vi.fn()
    env.editor.subscribe(listener)

    env.fakeProposals.proposals = [p1, p2]
    env.editor.proposalsChanged(BOARD_FILE)
    await tick()

    expect(env.editor.pendingProposals().map((p) => p.proposal.id)).toEqual(['p-crop-1'])
    expect(env.markOf('p-crop-2', 1)).toBeNull()
    expect(listener).not.toHaveBeenCalled()

    // Cancelling crop reveals the arrival immediately and notifies.
    env.editor.cancelCrop()
    await tick()
    expect(env.editor.getState().cropping).toBe(false)
    expect(listener).toHaveBeenCalled()
    expect(env.editor.pendingProposals().map((p) => p.proposal.id)).toEqual(['p-crop-1', 'p-crop-2'])
    expect(env.markOf('p-crop-2', 1)).not.toBeNull()
  })
})

describe('T37, A36: nothing else sees a pending item', () => {
  it('T37, A36: pending items do not change getDoc, saves, undo depth, Select all, copy, layers or liveView', async () => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(
      doc,
      [
        { kind: 'add-frame', title: 'Pending frame', name: 'pf' },
        { kind: 'add-text', words: 'Pending card', place: { in: '#pf' } },
        { kind: 'add-text', note: LINER_NOTE },
        { kind: 'add-image', file: 'insert.png', caption: 'Pending insert' },
        { kind: 'add-wire', from: 'f-sleeves', to: '#pf', arrow: true },
        { kind: 'move', items: ['tx-loose'], place: { in: 'f-notes' } },
        { kind: 'resize', item: 'f-notes', width: 560 },
        { kind: 'words', item: 'tx-notes', words: 'Pending words' },
        { kind: 'delete', item: 'im-cover' },
        { kind: 'caption', image: 'im-back', words: 'Pending back caption' },
      ],
      { id: 'p-all-kinds' },
    )

    // Compare a board with no proposals against the exact same board with all 10 pending rows.
    const hostA = document.createElement('div')
    document.body.appendChild(hostA)
    const clean = await setupProposalEditor(hostA, { doc, proposals: [] })
    editors.push(clean.editor)

    const withPending = await open({ doc, proposals: [p] })
    await withPending.flushTimers()

    expect(withPending.editor.pendingProposals()).toHaveLength(1)
    expect(withPending.editor.pendingProposals()[0]!.rows).toHaveLength(10)

    // getDoc, saved board, undo depth, objectCount, layers, liveView are identical.
    expect(withPending.getDoc()).toEqual(clean.getDoc())
    expect(withPending.store.saves).toHaveLength(0)
    expect(withPending.editor.getState().canUndo).toBe(false)
    expect(withPending.editor.getState().canRedo).toBe(false)
    expect(withPending.editor.getState().objectCount).toBe(clean.editor.getState().objectCount)
    expect(withPending.editor.getState().layers).toEqual(clean.editor.getState().layers)
    expect(withPending.editor.liveView()).toEqual(clean.editor.liveView())

    // Select all selects only real unlocked items, never pending ones.
    clean.editor.selectAll()
    withPending.editor.selectAll()
    expect(withPending.editor.liveView()!.selectedIds).toEqual(clean.editor.liveView()!.selectedIds)

    // Copy serializes only the real selected items, never pending ones.
    const copiedData = new Map<string, string>()
    const copyEvent = new Event('copy', { bubbles: true, cancelable: true })
    Object.defineProperty(copyEvent, 'clipboardData', {
      value: { setData: (type: string, value: string) => copiedData.set(type, value), clearData: () => copiedData.clear() },
    })
    document.body.dispatchEvent(copyEvent)
    const payload = decodeBoardClipboard(copiedData.get(BOARD_CLIPBOARD_TYPE) ?? '')
    expect(payload).not.toBeNull()
    const realIds = new Set([...doc.frames.map((f) => f.id), ...doc.objects.map((o) => o.id)])
    for (const f of payload!.scene.frames) expect(realIds.has(f.id)).toBe(true)
    for (const o of payload!.scene.objects) expect(realIds.has(o.id)).toBe(true)

    // Real pointer hit-testing, drag, marquee, double-click through marks and read_picture
    // cannot be proved on the fake Fabric; they are verified in e2e/pendingLayer.spec.ts.
    hostA.remove()
  })
})

describe('T38, T40, T41, A36, A37: marks in .pending-layer and pendingShown toggle', () => {
  it('T38, T40, T41: draws one mark per row with its number as its only text; marks out-of-date rows on existing targets with resolved absent; omits marks when target is gone or addition is out of date', async () => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(
      doc,
      [
        { kind: 'add-text', words: 'Sleeve note', place: { below: 'im-cover' } },
        { kind: 'move', items: ['tx-loose'], place: { in: 'f-notes' } },
        { kind: 'delete', item: 'im-back' },
        { kind: 'add-frame', title: 'Temp frame', name: 'temp' },
        { kind: 'add-wire', from: 'f-sleeves', to: '#temp', arrow: true },
      ],
      { id: 'p-marks', outcomes: { 4: { state: 'rejected' } } },
    )
    const env = await open({ doc, proposals: [p] })

    const layer = host.querySelector<HTMLElement>('.pending-layer')
    expect(layer).not.toBeNull()
    expect(layer!.getAttribute('aria-hidden')).toBe('true')

    // Row 5 (add-wire to rejected #temp) is an out-of-date addition: NO mark and resolved absent (T40).
    const row5 = env.editor.pendingProposals()[0]!.rows.find((r) => r.n === 5)!
    expect(row5.status.state).toBe('out-of-date')
    expect(row5.resolved).toBeUndefined()
    expect(env.markOf('p-marks', 5)).toBeNull()

    // Rows 1, 2, 3 are pending and drawn with exact attributes and ONLY the row number as text (T41).
    expect(env.marks()).toHaveLength(3)
    const expected: Array<[number, string]> = [
      [1, 'add-text'],
      [2, 'move'],
      [3, 'delete'],
    ]
    for (const [n, kind] of expected) {
      const m = env.markOf('p-marks', n)
      expect(m, `mark ${n}`).not.toBeNull()
      expect(m!.dataset.proposal).toBe('p-marks')
      expect(m!.dataset.n).toBe(String(n))
      expect(m!.dataset.kind).toBe(kind)
      expect(m!.dataset.state).toBe('pending')
      expect(m!.textContent).toBe(String(n))
    }

    // Moving tx-loose puts row 2 out of date while its target still exists: mark stays with data-state="out-of-date",
    // text still only "2", and resolved is absent (T40, T41).
    const t = press(canvasOf(env.editor), env.obj('tx-loose'))
    dragBy(canvasOf(env.editor), t, 40, 20)
    release(canvasOf(env.editor), t)
    await tick()
    const row2 = env.editor.pendingProposals()[0]!.rows.find((r) => r.n === 2)!
    expect(row2.status.state).toBe('out-of-date')
    expect(row2.resolved).toBeUndefined()
    expect(env.markOf('p-marks', 2)?.dataset.state).toBe('out-of-date')
    expect(env.markOf('p-marks', 2)?.textContent).toBe('2')

    // Deleting im-back leaves row 3's target gone: row 3 has NO mark in .pending-layer and resolved is absent (T40).
    env.select('im-back')
    env.editor.deleteSelection()
    await tick()
    const row3 = env.editor.pendingProposals()[0]!.rows.find((r) => r.n === 3)!
    expect(row3.status.state).toBe('out-of-date')
    expect(row3.resolved).toBeUndefined()
    expect(env.markOf('p-marks', 3)).toBeNull()
    expect(env.marks()).toHaveLength(2)
  })

  it('T38: setPendingShown(false) removes only the marks while keeping pendingProposals and board state; setPendingShown(true) restores them', async () => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(
      doc,
      [
        { kind: 'add-text', words: 'Draft note' },
        { kind: 'resize', item: 'im-back', times: 1.4 },
      ],
      { id: 'p-toggle' },
    )
    const env = await open({ doc, proposals: [p] })
    const docBefore = env.getDoc()
    const listener = vi.fn()
    env.editor.subscribe(listener)

    expect(env.editor.pendingShown()).toBe(true)
    expect(env.marks()).toHaveLength(2)

    env.editor.setPendingShown(false)
    expect(env.editor.pendingShown()).toBe(false)
    expect(env.marks()).toHaveLength(0)
    expect(env.editor.pendingProposals()).toHaveLength(1)
    expect(env.editor.pendingProposals()[0]!.rows).toHaveLength(2)
    expect(env.getDoc()).toEqual(docBefore)
    expect(env.editor.getState().canUndo).toBe(false)
    expect(env.store.saves).toHaveLength(0)
    expect(listener).toHaveBeenCalled()

    env.editor.setPendingShown(true)
    expect(env.editor.pendingShown()).toBe(true)
    expect(env.marks()).toHaveLength(2)
  })
})
