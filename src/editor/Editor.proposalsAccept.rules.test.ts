/**
 * Editor rules for accepting and rejecting proposals, pending server outcomes and undo/redo
 * (Step 7c, Slice 7 plan: A20 to A27, T3, T6, T12, T20, T33 to T36, decisions 6 to 9).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeBoardFile } from '../model/boardFile.ts'
import { parseDoc, serializeDoc } from '../model/doc.ts'
import type { Proposal } from '../model/proposals/index.ts'
import type { FrameRecord, ImageRecord, TextRecord } from '../model/types.ts'
import { BoardConflictError, VaultUnreachableError } from '../persistence/boardStore.ts'
import { HttpBoardStore } from '../persistence/httpBoardStore.ts'
import { textRevision } from '../persistence/sha256.ts'
import type { LoadAnswer, SaveAnswer } from '../persistence/vaultApi.ts'
import { Editor } from './Editor.ts'
import {
  BOARD_FILE,
  INSERT_ASSET,
  INSERT_FILE,
  LINER_NOTE,
  LINER_NOTE_WORDS,
  PRESSING_NOTE,
  buildProposal,
  makeMoodboardDoc,
  setupProposalEditor,
} from './Editor.proposals.testkit.ts'
import { dragBy, press, release, tick } from './testing/drive.ts'
import { insertText, startEditing } from './testing/editing.ts'
import { FakeAssets, FakeCardMeasurer, stubTextLayout } from './testing/fakes.ts'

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

describe('T33, A22: acceptProposal guards and finishing a text edit', () => {
  it('keeps a missing library font pending and accepts the other styles without changing the text', async () => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(doc, [
      { kind: 'style', item: 'GQ', style: { font: 'mono' } },
      { kind: 'style', item: 'F3', style: { fill: '#334455' } },
    ])
    const first = p.items[0]!
    if (first.kind !== 'style') throw Error('Expected a style row')
    first.style.font = `font-${'a'.repeat(64)}`
    first.fontName = 'Unavailable'
    const { editor, getDoc } = await open({ doc, proposals: [p] })
    const shown = (await editor.previewProposal(p.id, editor.versionBoard()))!
    expect(shown.plan.notApplied).toEqual([{ n: 1, why: 'The proposed font is unavailable.' }])
    expect((await editor.acceptProposal(p.id, undefined, shown)).applied).toEqual([2])
    expect(getDoc().frames[0]!.fill).toBe('#334455')
    expect(getDoc().objects.find(o => o.id === 'tx-notes')).not.toHaveProperty('font')
    expect(editor.pendingProposals()[0]!.rows.map(row => row.n)).toEqual([1])
    expect((await editor.rejectProposal(p.id, [1])).applied).toEqual([1])
    await tick()
    editor.undo()
    expect(getDoc().frames[0]!.fill).toBeUndefined()
    expect(editor.pendingProposals()).toHaveLength(0)
  })

  it('Versions refuses to accept an old view after the board or proposal changes, then uses the ids shown on refresh', async () => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(doc, [
      { kind: 'add-text', words: 'A new credit' },
      { kind: 'add-text', words: 'A second credit' },
    ], { id: 'p-version' })
    const { editor, getDoc, fakeProposals } = await open({ doc, proposals: [p] })
    const show = async () => (await editor.previewProposal(p.id, editor.versionBoard()))!
    const first = await show()
    expect(first.plan.result?.applied).toEqual([1, 2])
    expect(editor.getState().canUndo).toBe(false)
    editor.setTitle('Revised title')
    const changed = getDoc()
    expect((await editor.acceptProposal(p.id, undefined, first)).applied).toEqual([])
    expect(fakeProposals.decideCalls).toHaveLength(0)

    const next = await show()
    await editor.rejectProposal(p.id, [2])
    expect((await editor.acceptProposal(p.id, undefined, next)).applied).toEqual([])
    expect(getDoc()).toEqual(changed)
    expect(fakeProposals.decideCalls).toHaveLength(1)

    const refreshed = await show()
    const made = refreshed.plan.result!.made[0]!
    expect((await editor.acceptProposal(p.id, undefined, refreshed)).applied).toEqual([1])
    expect(getDoc().objects.find(o => o.id === made.id)).toMatchObject({ text: 'A new credit' })
    editor.undo()
    expect(getDoc().objects).toEqual(changed.objects)
  })

  it('T33, A22: does nothing before load, on a read-only board, mid-gesture and mid-crop (no change, no undo step, nothing sent)', async () => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(doc, [{ kind: 'add-text', words: 'Guarded addition' }], { id: 'p-guard' })

    // 1. Before load finishes.
    const beforeLoad = await open({ doc, proposals: [p], holdLoad: true })
    const resBefore = await beforeLoad.editor.acceptProposal('p-guard')
    expect(resBefore.applied).toEqual([])
    expect(beforeLoad.fakeProposals.decideCalls).toHaveLength(0)
    expect(beforeLoad.editor.getState().canUndo).toBe(false)

    beforeLoad.store.releaseLoad()
    await beforeLoad.initPromise
    await tick()

    // 2. Mid-gesture (unsettled drag).
    const docBeforeDrag = beforeLoad.getDoc()
    const t = press(beforeLoad.canvas, beforeLoad.obj('tx-loose'))
    dragBy(beforeLoad.canvas, t, 20, 10)
    const resDrag = await beforeLoad.editor.acceptProposal('p-guard')
    expect(resDrag.applied).toEqual([])
    expect(beforeLoad.fakeProposals.decideCalls).toHaveLength(0)
    expect(beforeLoad.editor.pendingProposals()).toHaveLength(1)
    release(beforeLoad.canvas, t)
    await tick()
    // Undo the drag so board returns cleanly.
    beforeLoad.editor.undo()
    await tick()
    expect(beforeLoad.getDoc().objects.length).toBe(docBeforeDrag.objects.length)

    // 3. Mid-crop.
    beforeLoad.select('im-back')
    beforeLoad.editor.startCrop()
    const resCrop = await beforeLoad.editor.acceptProposal('p-guard')
    expect(resCrop.applied).toEqual([])
    expect(beforeLoad.fakeProposals.decideCalls).toHaveLength(0)
    expect(beforeLoad.editor.pendingProposals()).toHaveLength(1)
    beforeLoad.editor.cancelCrop()
    await tick()

    // 4. Read-only board (save conflict enters read-only).
    beforeLoad.store.saveError = new BoardConflictError()
    beforeLoad.editor.setTitle('Studio sleeves conflict')
    await beforeLoad.flushTimers()
    expect(beforeLoad.editor.getState().readOnly).not.toBeNull()
    const countBeforeRo = beforeLoad.getDoc().objects.length
    const resRo = await beforeLoad.editor.acceptProposal('p-guard')
    expect(resRo.applied).toEqual([])
    expect(beforeLoad.fakeProposals.decideCalls).toHaveLength(0)
    expect(beforeLoad.getDoc().objects.length).toBe(countBeforeRo)
    expect(beforeLoad.editor.pendingProposals()).toHaveLength(1)
  })

  it('T33, A22: finishes an open text edit first; if that edit puts the accepted row out of date, it is not applied', async () => {
    const doc = makeMoodboardDoc()
    const p1 = buildProposal(doc, [{ kind: 'add-text', words: 'Added after edit ends' }], { id: 'p-after-edit' })
    const p2 = buildProposal(doc, [{ kind: 'words', item: 'tx-notes', words: 'Agent words' }], { id: 'p-stale-edit' })
    const env = await open({ doc, proposals: [p1, p2] })

    // Open text edit on tx-notes and type without pressing Escape.
    env.select('tx-notes')
    startEditing(env.editor, env.obj('tx-notes'), 'end')
    insertText(env.editor, ' — typed by hand')
    expect(env.editor.getState().editingText).toBe(true)

    // Accepting p2 finishes the edit first -> tx-notes changed -> p2's words row is now out of date and NOT applied.
    const r2 = await env.editor.acceptProposal('p-stale-edit')
    expect(env.editor.getState().editingText).toBe(false)
    expect(r2.applied).toEqual([])
    expect(r2.notApplied).toEqual([{ n: 1, why: expect.stringContaining('was edited since.') }])
    expect(env.fakeProposals.decideCalls).toHaveLength(0)
    const txNotes = env.getDoc().objects.find((o) => o.id === 'tx-notes') as TextRecord
    expect(txNotes.text).toContain('typed by hand')

    // Starting another edit and accepting p1 finishes the edit and applies p1.
    env.select('tx-loose')
    startEditing(env.editor, env.obj('tx-loose'), 'end')
    insertText(env.editor, ' + foil')
    const r1 = await env.editor.acceptProposal('p-after-edit')
    expect(env.editor.getState().editingText).toBe(false)
    expect(r1.applied).toEqual([1])
    expect(r1.notApplied).toEqual([])
    expect((env.getDoc().objects.find((o) => o.id === 'tx-loose') as TextRecord).text).toContain('+ foil')
    expect(env.getDoc().objects.some((o) => o.type === 'text' && o.text === 'Added after edit ends')).toBe(true)
  })
})

describe('T33, A20, A21, A24, A26, T3, T12, T20: undo steps, partial/stale rows, #name deps, selection and all 9 kinds', () => {
  it('T33: reports the selected rows, or all rows when the selection is omitted', async () => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(
      doc,
      [
        { kind: 'add-text', words: 'One' },
        { kind: 'add-text', words: 'Two' },
        { kind: 'add-text', words: 'Three' },
      ],
      { id: 'p-selection' },
    )
    const env = await open({ doc, proposals: [p] })
    const startCount = env.getDoc().objects.length

    const rBatch = await env.editor.acceptProposal('p-selection', [1, 2])
    expect(rBatch).toEqual({ applied: [1, 2], notApplied: [] })
    expect(env.getDoc().objects).toHaveLength(startCount + 2)

    const rOne = await env.editor.acceptProposal('p-selection', [3])
    expect(rOne).toEqual({ applied: [3], notApplied: [] })
    expect(env.getDoc().objects).toHaveLength(startCount + 3)

    const pAll = buildProposal(
      env.getDoc(),
      [
        { kind: 'add-text', words: 'Alpha' },
        { kind: 'add-text', words: 'Beta' },
      ],
      { id: 'p-all' },
    )
    env.fakeProposals.proposals = [pAll]
    env.editor.proposalsChanged(BOARD_FILE)
    await tick()
    const resAll = await env.editor.acceptProposal('p-all')
    expect(resAll).toEqual({ applied: [1, 2], notApplied: [] })
    expect(env.getDoc().objects).toHaveLength(startCount + 5)
  })

  it('T33, T12: skips out-of-date rows (answered in notApplied) while applying the rest; nothing applied sends nothing and makes no undo step', async () => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(
      doc,
      [
        { kind: 'add-text', words: 'Still valid card' },
        { kind: 'move', items: ['tx-loose'], place: { in: 'f-notes' } },
        { kind: 'resize', item: 'im-back', times: 1.5 },
      ],
      { id: 'p-mixed' },
    )
    const env = await open({ doc, proposals: [p] })

    // Move tx-loose so row 2 becomes out of date.
    const t = press(env.canvas, env.obj('tx-loose'))
    dragBy(env.canvas, t, 50, 20)
    release(env.canvas, t)
    await tick()
    const movedPos = env.getDoc().objects.find((o) => o.id === 'tx-loose')!

    // Accepting only the out-of-date row: nothing applied, no undo step, nothing sent.
    const undoBefore = env.inner.history.current
    const rNone = await env.editor.acceptProposal('p-mixed', [2])
    expect(rNone.applied).toEqual([])
    expect(rNone.notApplied).toEqual([{ n: 2, why: expect.stringContaining('was moved since.') }])
    expect(env.fakeProposals.decideCalls).toHaveLength(0)
    expect(env.inner.history.current).toEqual(undoBefore)

    // Accepting all: rows 1 and 3 land in one step; row 2 is reported in notApplied and not sent.
    const rRest = await env.editor.acceptProposal('p-mixed')
    expect(rRest.applied).toEqual([1, 3])
    expect(rRest.notApplied).toEqual([{ n: 2, why: expect.stringContaining('was moved since.') }])
    expect(env.fakeProposals.decideCalls).toHaveLength(1)
    const sent = env.fakeProposals.decideCalls[0]!.outcomes
    expect(sent.map((o) => o.n)).toEqual([1, 3])
    expect(sent[0]!.state).toBe('accepted')
    expect(typeof sent[0]!.made).toBe('string')
    expect(sent[1]).toEqual({ n: 3, state: 'accepted' })
    // tx-loose stayed where the user moved it.
    const afterLoose = env.getDoc().objects.find((o) => o.id === 'tx-loose')!
    expect({ left: afterLoose.left, top: afterLoose.top }).toEqual({ left: movedPos.left, top: movedPos.top })
  })

  it('T33, A26, T3, T20, Decision 9: accepting a row that depends on a #name addition brings the addition in one step and sends both with made ids', async () => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(
      doc,
      [
        { kind: 'add-frame', title: 'Spread B', name: 'spread-b' },
        { kind: 'add-text', words: 'Tracklist draft', place: { in: '#spread-b' } },
        { kind: 'add-wire', from: 'f-sleeves', to: '#spread-b', arrow: true },
      ],
      { id: 'p-dep' },
    )
    const env = await open({ doc, proposals: [p] })
    const framesBefore = env.getDoc().frames.length
    const objsBefore = env.getDoc().objects.length

    // Ask only for row 2: must pull in row 1 (#spread-b) too, in one undo step, without row 3.
    const res = await env.editor.acceptProposal('p-dep', [2])
    expect(res).toEqual({ applied: [1, 2], notApplied: [] })

    const after = env.getDoc()
    expect(after.frames).toHaveLength(framesBefore + 1)
    expect(after.objects).toHaveLength(objsBefore + 1)
    const newFrame = after.frames.find((f) => f.name === 'Spread B')!
    const newText = after.objects.find((o) => o.type === 'text' && o.text === 'Tracklist draft') as TextRecord
    expect(newText.frameId).toBe(newFrame.id)

    expect(env.fakeProposals.decideCalls).toHaveLength(1)
    expect(env.fakeProposals.decideCalls[0]!.outcomes).toEqual([
      { n: 1, state: 'accepted', made: newFrame.id },
      { n: 2, state: 'accepted', made: newText.id },
    ])

    // Single undo step removes both.
    env.editor.undo()
    expect(env.getDoc().frames).toHaveLength(framesBefore)
    expect(env.getDoc().objects).toHaveLength(objsBefore)
  })

  it('T33, T12: accepting only the second of two cards proposed below an item places it directly below that item', async () => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(
      doc,
      [
        { kind: 'add-text', words: 'First below loose', place: { below: 'tx-loose' } },
        { kind: 'add-text', words: 'Second below loose', place: { below: 'tx-loose' } },
      ],
      { id: 'p-partial-place' },
    )
    const env = await open({ doc, proposals: [p] })
    const previewFirst = env.editor.pendingProposals()[0]!.rows[0]!.resolved
    const previewSecond = env.editor.pendingProposals()[0]!.rows[1]!.resolved
    expect(previewFirst?.kind).toBe('add-text')
    expect(previewSecond?.kind).toBe('add-text')
    if (previewFirst?.kind === 'add-text' && previewSecond?.kind === 'add-text') {
      // In the all-rows preview, row 2 stacks below row 1.
      expect(previewSecond.box.top).toBeGreaterThan(previewFirst.box.top)
    }

    // Accepting ONLY row 2 puts it straight below tx-loose (where row 1 would have landed).
    await env.editor.acceptProposal('p-partial-place', [2])
    const landed = env.getDoc().objects.find((o) => o.type === 'text' && o.text === 'Second below loose') as TextRecord
    expect(landed).toBeDefined()
    if (previewFirst?.kind === 'add-text') {
      expect(landed.left).toBe(previewFirst.box.left)
      expect(landed.top).toBe(previewFirst.box.top)
    }
  })

  it('T33, A20, A23, A24, T3, T6, T20: all nine kinds apply like hand actions, save note words, preserve selection, and round-trip through serializeDoc/parseDoc', async () => {
    const doc = makeMoodboardDoc()
    // Select tx-loose and tx-notes; we will delete tx-notes and add new items to verify selection preservation.
    const p = buildProposal(
      doc,
      [
        { kind: 'add-frame', title: 'Gatefold', width: 520, height: 360, name: 'gatefold' },
        { kind: 'add-text', words: 'Matte varnish notes', place: { in: '#gatefold' } },
        { kind: 'add-text', note: LINER_NOTE, place: { in: '#gatefold' } },
        { kind: 'add-image', file: 'insert.png', caption: 'Insert sheet', place: { in: '#gatefold' } },
        { kind: 'add-wire', from: 'f-sleeves', to: '#gatefold', arrow: true },
        { kind: 'move', items: ['tx-loose'], place: { in: 'f-notes' } },
        { kind: 'resize', item: 'im-cover', times: 0.75 },
        { kind: 'words', item: 'nt-pressing', words: '# Pressing notes\n\nTest pressing due 21 March' },
        { kind: 'caption', image: 'im-back', words: 'Back cover sleeve' },
        { kind: 'delete', item: 'tx-notes' },
      ],
      { id: 'p-nine' },
    )
    const env = await open({ doc, proposals: [p] })
    env.select('tx-loose', 'tx-notes')

    const res = await env.editor.acceptProposal('p-nine')
    expect(res).toEqual({ applied: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], notApplied: [] })

    const after = env.getDoc()

    // 1. add-frame: Gatefold frame created with requested size, owning only what was placed in it.
    const gatefold = after.frames.find((f) => f.name === 'Gatefold') as FrameRecord
    expect(gatefold).toMatchObject({ width: 520, height: 360 })

    // 2. add-text (plain): card on paper owned by Gatefold.
    const varnish = after.objects.find((o) => o.type === 'text' && o.text === 'Matte varnish notes') as TextRecord
    expect(varnish).toBeDefined()
    expect(varnish.surface).toBe('card')
    expect(varnish.frameId).toBe(gatefold.id)

    // 3. add-text (note card): card with noteFile = LINER_NOTE and its file's words.
    const liner = after.objects.find((o) => o.type === 'text' && o.noteFile === LINER_NOTE) as TextRecord
    expect(liner).toBeDefined()
    expect(liner.frameId).toBe(gatefold.id)

    // 4. add-image (with caption, T39): fetched via proposals.image (not preloaded), keeps assetId and bytes, plus attached caption.
    expect(env.fakeProposals.imageCalls).toEqual([{ id: INSERT_ASSET.id, file: INSERT_FILE }])
    const insertImg = after.objects.find((o) => o.type === 'image' && o.assetId === INSERT_ASSET.id) as ImageRecord
    expect(insertImg).toBeDefined()
    expect(env.assets.bytes(insertImg.assetId)).toEqual(INSERT_ASSET)
    const insertCap = after.objects.find((o) => o.type === 'text' && o.captionOf === insertImg.id) as TextRecord
    expect(insertCap?.text).toBe('Insert sheet')

    // 5. add-wire: wire connects f-sleeves -> Gatefold with arrow.
    expect(after.wires?.some((w) => w.fromFrameId === 'f-sleeves' && w.toFrameId === gatefold.id && w.arrow === true)).toBe(true)

    // 6. move: tx-loose moved into f-notes and owned by f-notes.
    const loose = after.objects.find((o) => o.id === 'tx-loose') as TextRecord
    expect(loose.frameId).toBe('f-notes')

    // 7. resize: im-cover scaled by 0.75.
    const cover = after.objects.find((o) => o.id === 'im-cover') as ImageRecord
    expect(cover.scaleX).toBeCloseTo(0.75, 4)
    expect(cover.scaleY).toBeCloseTo(0.75, 4)

    // 8. words on a note card (A23): card updated and saved through NoteApi.save.
    const pressingCard = after.objects.find((o) => o.id === 'nt-pressing') as TextRecord
    expect(pressingCard.text).toContain('21 March')
    await env.flushTimers()
    expect(env.fakeNotes.calls.some((c) => c.op === 'save' && c.args[0] === PRESSING_NOTE && String(c.args[1]).includes('21 March'))).toBe(true)

    // 9. caption on im-back: created attached to im-back on bottom side.
    const backCap = after.objects.find((o) => o.type === 'text' && o.captionOf === 'im-back') as TextRecord
    expect(backCap).toBeDefined()
    expect(backCap.text).toBe('Back cover sleeve')
    expect(backCap.captionSide).toBeUndefined()

    // 10. delete: tx-notes removed.
    expect(after.objects.some((o) => o.id === 'tx-notes')).toBe(false)

    // Selection stayed as it was, less deleted tx-notes; none of the additions became selected.
    expect(env.editor.liveView()!.selectedIds).toEqual(['tx-loose'])

    // Outcomes carry `made` for add-frame (1), add-text (2, 3), add-image (4), and NOT for wire/move/resize/words/caption/delete.
    const outcomes = env.fakeProposals.decideCalls[0]!.outcomes
    expect(outcomes).toEqual([
      { n: 1, state: 'accepted', made: gatefold.id },
      { n: 2, state: 'accepted', made: varnish.id },
      { n: 3, state: 'accepted', made: liner.id },
      { n: 4, state: 'accepted', made: insertImg.id },
      { n: 5, state: 'accepted' },
      { n: 6, state: 'accepted' },
      { n: 7, state: 'accepted' },
      { n: 8, state: 'accepted' },
      { n: 9, state: 'accepted' },
      { n: 10, state: 'accepted' },
    ])

    // A20: board after accept reads back through serializeDoc and parseDoc unchanged.
    const roundTripped = parseDoc(structuredClone(serializeDoc(after)))
    expect(roundTripped).toEqual(after)
  })

  it('T33, A24: deleting a captioned image takes its caption with it, and deleting a note’s last card bins the note file with the Undo line', async () => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(
      doc,
      [
        { kind: 'delete', item: 'im-cover' },
        { kind: 'delete', item: 'nt-pressing' },
      ],
      { id: 'p-del-side-effects' },
    )
    const env = await open({ doc, proposals: [p] })

    const res = await env.editor.acceptProposal('p-del-side-effects')
    expect(res).toEqual({ applied: [1, 2], notApplied: [] })
    await tick()

    const after = env.getDoc()
    expect(after.objects.some((o) => o.id === 'im-cover')).toBe(false)
    expect(after.objects.some((o) => o.id === 'cp-cover')).toBe(false)
    expect(after.objects.some((o) => o.id === 'nt-pressing')).toBe(false)

    // Last card of Pressing notes.md was deleted -> binned via NoteApi.remove with onlyIfUnreferenced, and notice offers Undo.
    expect(
      env.fakeNotes.calls.some(
        (c) => c.op === 'remove' && c.args[0] === PRESSING_NOTE && (c.args[1] as { onlyIfUnreferenced?: boolean } | undefined)?.onlyIfUnreferenced === true,
      ),
    ).toBe(true)
    expect(env.editor.getState().notice?.undo).toBe(true)
  })

  it('T33, A20, T12: refuses to commit if accepting a row would produce a board that parseDoc would refuse', async () => {
    const doc = makeMoodboardDoc()
    // Hand-crafted proposal bypassing readDraft: a resize so large that the frame's width is no longer
    // a finite number, which the board file cannot hold (writeBoardFile refuses it).
    const tooLong: Proposal = {
      v: 1,
      id: 'p-unstorable',
      board: 'board-studio',
      author: { kind: 'agent', name: 'Codex' },
      run: 'run-bad',
      at: 1_765_000_099_000,
      reason: 'Overflow words',
      base: 'rev-seed',
      items: [
        {
          n: 1,
          kind: 'resize',
          item: 'f-sleeves',
          times: 1e308,
          saw: { kind: 'frame', left: 0, top: 0, width: 640, height: 520 },
        },
      ],
    }
    const env = await open({ doc, proposals: [tooLong] })
    const before = env.getDoc()

    const res = await env.editor.acceptProposal('p-unstorable')
    expect(res.applied).toEqual([])
    expect(env.getDoc()).toEqual(before)
    expect(env.editor.getState().canUndo).toBe(false)
    expect(env.fakeProposals.decideCalls).toHaveLength(0)
  })

  it('T39: accepting an add-image whose file is gone or cannot be fetched answers notApplied with "The image’s file is gone." and still applies other valid rows', async () => {
    const doc = makeMoodboardDoc()
    const pGoneOnly = buildProposal(
      doc,
      [{ kind: 'add-image', file: 'missing.png' }],
      { id: 'p-img-gone', images: new Map([['missing.png', { asset: 'asset-gone', width: 200, height: 150 }]]) },
    )
    const env = await open({ doc, proposals: [] })
    env.fakeProposals.images.set('asset-gone', { file: null })
    env.fakeProposals.proposals = [pGoneOnly]
    env.editor.proposalsChanged(BOARD_FILE)
    await tick()

    // Gone-only proposal: not applied, exact sentence, no undo step, nothing sent.
    const rGone = await env.editor.acceptProposal('p-img-gone')
    expect(rGone).toEqual({ applied: [], notApplied: [{ n: 1, why: 'The image’s file is gone.' }] })
    expect(env.editor.getState().canUndo).toBe(false)
    expect(env.fakeProposals.decideCalls).toHaveLength(0)

    // Mixed proposal where image fetch returns null (404) alongside a valid text addition: text lands, image is notApplied.
    const pMixed = buildProposal(
      doc,
      [
        { kind: 'add-image', file: 'vanished.png' },
        { kind: 'add-text', words: 'Still lands beside missing image' },
      ],
      { id: 'p-img-404', images: new Map([['vanished.png', { asset: 'asset-404', width: 200, height: 150 }]]) },
    )
    env.fakeProposals.images.set('asset-404', { file: 'vanished-asset404.png' }) // file named, but asset missing -> image() returns null
    env.fakeProposals.proposals = [pMixed]
    env.editor.proposalsChanged(BOARD_FILE)
    await tick()

    const rMixed = await env.editor.acceptProposal('p-img-404')
    expect(rMixed).toEqual({ applied: [2], notApplied: [{ n: 1, why: 'The image’s file is gone.' }] })
    expect(env.getDoc().objects.some((o) => o.type === 'text' && o.text === 'Still lands beside missing image')).toBe(true)
    expect(env.getDoc().objects.some((o) => o.type === 'image' && o.assetId === 'asset-404')).toBe(false)
    expect(env.fakeProposals.decideCalls).toHaveLength(1)
    expect(env.fakeProposals.decideCalls[0]!.outcomes.map((o) => o.n)).toEqual([2])
  })

  it('T39: accepting an add-image over HttpBoardStore saves the board with that assetId and never uploads the image a second time', async () => {
    const baseBoard = { title: 'Studio sleeves', frames: [], objects: [] }
    const seedText = writeBoardFile(baseBoard, { id: 'b-img-noupload', savedBy: 'naky' })!
    const seedRev = textRevision(seedText)
    const p = buildProposal(
      makeMoodboardDoc({ frames: [], objects: [], wires: [] }),
      [{ kind: 'add-image', file: 'insert.png' }],
      { id: 'p-img-http', images: new Map([['insert.png', { asset: INSERT_ASSET.id, width: 400, height: 300 }]]) },
    )
    const requests: Array<{ method: string; path: string }> = []
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url, 'http://127.0.0.1')
        const method = init?.method ?? 'GET'
        requests.push({ method, path: url.pathname + url.search })
        if (url.pathname === `/api/boards/${encodeURIComponent(BOARD_FILE)}` && method === 'GET') {
          const ans: LoadAnswer = { state: 'ok', device: 'naky', file: BOARD_FILE, rev: seedRev, text: seedText, images: [] }
          return json(ans)
        }
        if (url.pathname === `/api/boards/${encodeURIComponent(BOARD_FILE)}/proposals` && method === 'GET') {
          return json({ ok: true, proposals: [p], images: [[INSERT_ASSET.id, INSERT_FILE]] })
        }
        if (url.pathname === `/api/assets/${encodeURIComponent(INSERT_FILE)}` && method === 'GET') {
          return new Response(new Uint8Array(INSERT_ASSET.bytes), { status: 200, headers: { 'Content-Type': 'image/png' } })
        }
        if (url.pathname === `/api/boards/${encodeURIComponent(BOARD_FILE)}/proposals/${encodeURIComponent(p.id)}/outcomes` && method === 'POST') {
          return json({ ok: true, proposal: p })
        }
        if (url.pathname === `/api/boards/${encodeURIComponent(BOARD_FILE)}/save` && method === 'POST') {
          const body = JSON.parse(String(init?.body)) as { rev: string }
          const ans: SaveAnswer = { ok: true, rev: body.rev, file: BOARD_FILE }
          return json(ans)
        }
        throw new Error(`Unexpected fetch: ${method} ${url.pathname}`)
      }),
    )

    const store = new HttpBoardStore({ baseUrl: 'http://127.0.0.1', board: BOARD_FILE })
    const ed = new Editor(host, store, new FakeAssets(), undefined, { measurer: new FakeCardMeasurer(), place: 'Studio' })
    editors.push(ed)
    await ed.init()
    await tick()

    const res = await ed.acceptProposal(p.id)
    expect(res).toEqual({ applied: [1], notApplied: [] })
    await vi.advanceTimersByTimeAsync(10_000)

    expect(requests.some((r) => r.method === 'POST' && r.path === `/api/boards/${encodeURIComponent(BOARD_FILE)}/save`)).toBe(true)
    expect(requests.filter((r) => r.method === 'PUT' && r.path.startsWith('/api/assets/'))).toEqual([])
  })

  it('T42, T6: acceptProposal waits for an outstanding note read of a note not yet on the board and lands the card with its words', async () => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(
      doc,
      [{ kind: 'add-text', note: LINER_NOTE, place: { in: 'f-notes' } }],
      { id: 'p-wait-note' },
    )
    const env = await open({ doc, proposals: [] })
    const readGate = env.fakeNotes.holdRead(LINER_NOTE)

    env.fakeProposals.proposals = [p]
    env.editor.proposalsChanged(BOARD_FILE)
    await tick()

    // Call acceptProposal while the note read is still in flight.
    let settled = false
    const pendingAccept = env.editor.acceptProposal('p-wait-note').then((r) => {
      settled = true
      return r
    })
    await tick()
    expect(settled).toBe(false)

    // Completing the read lets acceptProposal finish with the note's words on the new card.
    readGate.resolve({ ok: true, path: LINER_NOTE, content: LINER_NOTE_WORDS, revision: 'r-liner', size: LINER_NOTE_WORDS.length, modifiedAt: 1000 })
    const res = await pendingAccept
    expect(res).toEqual({ applied: [1], notApplied: [] })
    const added = env.getDoc().objects.find((o) => o.type === 'text' && o.noteFile === LINER_NOTE) as TextRecord
    expect(added).toBeDefined()
    expect(added.text).toContain('Side A opens softly.')
    expect(added.text).toContain('Warm tape hiss on track two.')
  })
})

describe('T34, A27: rejectProposal', () => {
  it('T34, A27: sends rejected outcomes (including out-of-date rows), changes no record, makes no undo step, and does not end a text edit', async () => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(
      doc,
      [
        { kind: 'add-text', words: 'Will be rejected' },
        { kind: 'move', items: ['tx-loose'], place: { in: 'f-notes' } },
      ],
      { id: 'p-rej' },
    )
    const env = await open({ doc, proposals: [p] })

    // Move tx-loose so row 2 is out of date, then save/clear tracking.
    const t = press(env.canvas, env.obj('tx-loose'))
    dragBy(env.canvas, t, 30, 10)
    release(env.canvas, t)
    await tick()
    const savesBefore = env.store.saves.length

    // Open a text edit on tx-notes: reject must NOT end it.
    env.select('tx-notes')
    startEditing(env.editor, env.obj('tx-notes'), 'end')
    insertText(env.editor, ' still editing')
    expect(env.editor.getState().editingText).toBe(true)
    // The board as it stands with the open edit's words: rejecting changes none of it.
    const docBefore = env.getDoc()

    // Reject all (including out-of-date row 2).
    const res = await env.editor.rejectProposal('p-rej')
    expect(res).toEqual({ applied: [1, 2], notApplied: [] })
    expect(env.editor.getState().editingText).toBe(true)
    expect(env.getDoc()).toEqual(docBefore)
    expect(env.store.saves).toHaveLength(savesBefore)
    expect(env.fakeProposals.decideCalls).toHaveLength(1)
    expect(env.fakeProposals.decideCalls[0]!.outcomes).toEqual([
      { n: 1, state: 'rejected' },
      { n: 2, state: 'rejected' },
    ])
    expect(env.editor.pendingProposals()).toEqual([])
  })

  it('T34: obeys guards (before load, read-only, mid-gesture, mid-crop) and sends nothing', async () => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(doc, [{ kind: 'add-text', words: 'Keep under guards' }], { id: 'p-rej-guard' })

    // Before load.
    const env = await open({ doc, proposals: [p], holdLoad: true })
    expect((await env.editor.rejectProposal('p-rej-guard')).applied).toEqual([])
    expect(env.fakeProposals.decideCalls).toHaveLength(0)

    env.store.releaseLoad()
    await env.initPromise
    await tick()

    // Mid-gesture.
    const t = press(env.canvas, env.obj('tx-loose'))
    dragBy(env.canvas, t, 15, 10)
    expect((await env.editor.rejectProposal('p-rej-guard')).applied).toEqual([])
    expect(env.fakeProposals.decideCalls).toHaveLength(0)
    release(env.canvas, t)
    await tick()

    // Mid-crop.
    env.select('im-back')
    env.editor.startCrop()
    expect((await env.editor.rejectProposal('p-rej-guard')).applied).toEqual([])
    expect(env.fakeProposals.decideCalls).toHaveLength(0)
    env.editor.cancelCrop()
    await tick()

    // Read-only.
    env.store.saveError = new BoardConflictError()
    env.editor.setTitle('Read-only conflict')
    await env.flushTimers()
    expect(env.editor.getState().readOnly).not.toBeNull()
    expect((await env.editor.rejectProposal('p-rej-guard')).applied).toEqual([])
    expect(env.fakeProposals.decideCalls).toHaveLength(0)
    expect(env.editor.pendingProposals()).toHaveLength(1)
  })
})

describe('T35: decisions the server has not taken yet, retries and invalid-outcomes', () => {
  it('T35: a decided row leaves at once before decide answers, and acceptProposal resolves once the board changes', async () => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(doc, [{ kind: 'add-text', words: 'Instant feedback' }], { id: 'p-fast' })
    const env = await open({ doc, proposals: [p] })
    const decideGate = env.fakeProposals.enqueueDecideDeferred()

    // acceptProposal resolves immediately once the board is changed, without waiting for decideGate.
    const res = await env.editor.acceptProposal('p-fast')
    expect(res).toEqual({ applied: [1], notApplied: [] })
    expect(env.editor.pendingProposals()).toEqual([])
    expect(env.marks()).toHaveLength(0)
    expect(env.getDoc().objects.some((o) => o.type === 'text' && o.text === 'Instant feedback')).toBe(true)

    // Resolving decideGate later finishes cleanly.
    const updated = env.fakeProposals.applyOutcomes('p-fast', env.fakeProposals.decideCalls[0]!.outcomes)!
    decideGate.resolve({ ok: true, proposal: updated })
    await tick()
    expect(env.editor.pendingProposals()).toEqual([])
  })

  it('T35: unreachable, busy and cannot-write keep the outcome and resend it on the next ask until answered', async () => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(doc, [{ kind: 'add-text', words: 'Retry outcome' }], { id: 'p-retry' })
    const env = await open({ doc, proposals: [p] })

    // 1st attempt: unreachable; 2nd: busy; 3rd: cannot-write; 4th: succeeds via default handler.
    env.fakeProposals.enqueueDecide(() => Promise.reject(new VaultUnreachableError()))
    env.fakeProposals.enqueueDecide(() => Promise.resolve({ ok: false, error: 'busy', detail: 'Proposal file is busy.' }))
    env.fakeProposals.enqueueDecide(() =>
      Promise.resolve({ ok: false, error: 'cannot-write', reason: 'permission', place: 'Studio/.yuriful/proposals', code: 'EACCES' }),
    )

    const res = await env.editor.acceptProposal('p-retry')
    expect(res).toEqual({ applied: [1], notApplied: [] })
    await tick()
    expect(env.fakeProposals.decideCalls).toHaveLength(1)
    const firstOutcomes = env.fakeProposals.decideCalls[0]!.outcomes
    // Decided row stays gone even though server still holds it undecided.
    expect(env.editor.pendingProposals()).toEqual([])

    // Next ask (busy): resends exact same outcomes and still hides row 1.
    env.editor.proposalsChanged(BOARD_FILE)
    await tick()
    expect(env.fakeProposals.decideCalls).toHaveLength(2)
    expect(env.fakeProposals.decideCalls[1]!.outcomes).toEqual(firstOutcomes)
    expect(env.editor.pendingProposals()).toEqual([])

    // Next ask (cannot-write): resends again.
    env.editor.proposalsChanged(BOARD_FILE)
    await tick()
    expect(env.fakeProposals.decideCalls).toHaveLength(3)
    expect(env.fakeProposals.decideCalls[2]!.outcomes).toEqual(firstOutcomes)
    expect(env.editor.pendingProposals()).toEqual([])

    // Next ask (succeeds): server records it; subsequent asks do NOT resend decide.
    env.editor.proposalsChanged(BOARD_FILE)
    await tick()
    expect(env.fakeProposals.decideCalls).toHaveLength(4)

    env.editor.proposalsChanged(BOARD_FILE)
    await tick()
    expect(env.fakeProposals.decideCalls).toHaveLength(4)
  })

  it('T35: invalid-outcomes drops the kept outcome, shows the server’s list, and keeps the board change already made', async () => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(
      doc,
      [
        { kind: 'add-text', words: 'Already decided elsewhere' },
        { kind: 'add-text', words: 'Still waiting on server' },
      ],
      { id: 'p-race' },
    )
    const env = await open({ doc, proposals: [p] })

    // Simulate another tab having already rejected row 1 before our accept's decide arrives.
    env.fakeProposals.applyOutcomes('p-race', [{ n: 1, state: 'rejected' }])
    env.fakeProposals.enqueueDecide(() =>
      Promise.resolve({ ok: false, error: 'invalid-outcomes', refusals: ['Change 1 was already decided.'] }),
    )

    const res = await env.editor.acceptProposal('p-race', [1])
    expect(res).toEqual({ applied: [1], notApplied: [] })
    await tick()

    // Board change made by Accept stays (it is an ordinary undo step).
    expect(env.getDoc().objects.some((o) => o.type === 'text' && o.text === 'Already decided elsewhere')).toBe(true)
    expect(env.editor.getState().canUndo).toBe(true)

    // Kept outcome is dropped: next ask does NOT resend decide, and server's list (row 2 waiting) shows.
    const callsAfterDrop = env.fakeProposals.decideCalls.length
    expect(env.editor.pendingProposals()[0]!.rows.map((r) => r.n)).toEqual([2])
    env.editor.proposalsChanged(BOARD_FILE)
    await tick()
    expect(env.fakeProposals.decideCalls).toHaveLength(callsAfterDrop)
    expect(env.editor.pendingProposals()[0]!.rows.map((r) => r.n)).toEqual([2])
  })
})

describe('T36, Decision 8: undo and redo after Accept', () => {
  it('T36, Decision 8: undo removes the change without bringing the row back or sending anything; redo puts the change back without sending anything', async () => {
    const doc = makeMoodboardDoc()
    const p = buildProposal(doc, [{ kind: 'add-text', words: 'Undoable card', place: { below: 'im-cover' } }], { id: 'p-undo' })
    const env = await open({ doc, proposals: [p] })
    const countBefore = env.getDoc().objects.length

    await env.editor.acceptProposal('p-undo')
    await tick()
    expect(env.getDoc().objects).toHaveLength(countBefore + 1)
    expect(env.editor.pendingProposals()).toEqual([])
    expect(env.marks()).toHaveLength(0)
    expect(env.fakeProposals.decideCalls).toHaveLength(1)

    // Undo: board returns, row stays gone, nothing sent.
    env.editor.undo()
    await tick()
    expect(env.getDoc().objects).toHaveLength(countBefore)
    expect(env.editor.pendingProposals()).toEqual([])
    expect(env.marks()).toHaveLength(0)
    expect(env.fakeProposals.decideCalls).toHaveLength(1)

    // Redo: change returns, nothing sent.
    env.editor.redo()
    await tick()
    expect(env.getDoc().objects).toHaveLength(countBefore + 1)
    expect(env.editor.pendingProposals()).toEqual([])
    expect(env.fakeProposals.decideCalls).toHaveLength(1)
  })
})
