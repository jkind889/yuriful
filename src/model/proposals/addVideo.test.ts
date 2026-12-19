import { expect, it } from 'vitest'
import { readBoardFile, writeBoardFile } from '../boardFile.ts'
import { captionGap } from '../captions.ts'
import { referencedAssetIds, serializeDoc } from '../doc.ts'
import { LAYOUT_GAP, LAYOUT_PAD } from '../frameLayout.ts'
import { captureCardId } from '../inboxPlacement.ts'
import type { BoardState } from '../ops.ts'
import { MAX_VIDEO_KEYFRAMES } from '../types.ts'
import { PLACE_GAP, acceptRows, changeRefs, itemWords, nameOf, parseProposal, proposedWords, readDraft, resolveItems, statusOf } from './index.ts'
import type { AddVideoItem, DraftVideo, Proposal } from './index.ts'
import { makeDraftContext, makeIdGen, makeProposal, makeSizer } from './proposals.testkit.ts'

const empty: BoardState = { title: 'Clips', frames: [], objects: [] }
const clip = { kind: 'add-video', file: 'sky.webm' }
const media = { asset: 'sky', posterAsset: 'cover', keyframeAssets: ['dawn', 'noon'], durationSec: 12.5, posterTimeSec: 0 }
const source = { ...media, width: 960, height: 540 }
const stored: AddVideoItem = { n: 1, kind: 'add-video', ...media, sourceWidth: 960, sourceHeight: 540 }
const inbox = 'a'.repeat(32)
const context = (video: DraftVideo = source) => ({ ...makeDraftContext(empty), videos: new Map([[clip.file, video]]) })
const sizer = makeSizer(32)

function proposal(rows: unknown[], extra: Partial<Proposal> = {}) {
  const draft = readDraft(rows, context())
  if (!draft.ok) throw Error(draft.refusals.join())
  const p = makeProposal(draft.items, extra)
  const parsed = parseProposal(JSON.parse(JSON.stringify(p)))
  expect(parsed).toStrictEqual(p)
  return parsed!
}

it('reports the missing file and the supplied refusal against their own changes', () => {
  expect(readDraft([clip], makeDraftContext(empty))).toEqual({ ok: false, refusals: ['Change 1: sky.webm was not found.'] })
  expect(readDraft([{ ...clip, file: 'missing.mp4' }, clip], context({ refusal: 'Cannot decode sky.webm.' }))).toEqual({
    ok: false, refusals: ['Change 1: missing.mp4 was not found.', 'Change 2: Cannot decode sky.webm.'],
  })
})

it('copies video metadata, permits the keyframe limit and omits an empty draft list', () => {
  const keys = Array.from({ length: MAX_VIDEO_KEYFRAMES }, (_, i) => 'frame-' + i)
  const result = readDraft([clip], context({ ...source, keyframeAssets: keys }))
  expect(result).toEqual({ ok: true, items: [{ ...stored, keyframeAssets: keys }] })
  if (!result.ok || result.items[0]?.kind !== 'add-video') throw Error('Expected a video')
  expect(result.items[0].keyframeAssets).not.toBe(keys)
  const p = makeProposal(result.items)
  const parsed = parseProposal(p)
  expect(parsed).toStrictEqual(p)
  expect((parsed!.items[0] as AddVideoItem).keyframeAssets).not.toBe(result.items[0].keyframeAssets)
  const minimal = { asset: 'clip', posterAsset: 'still', width: 80, height: 40, keyframeAssets: [] }
  expect(readDraft([clip], context(minimal))).toStrictEqual({
    ok: true, items: [{ n: 1, kind: 'add-video', asset: 'clip', posterAsset: 'still', sourceWidth: 80, sourceHeight: 40 }],
  })
  expect(parseProposal(makeProposal([{ ...stored, keyframeAssets: [] }]))).toBeNull()
})

it('rejects malformed metadata at both the draft and stored boundaries', () => {
  for (const patch of [
    { asset: '' }, { posterAsset: '' }, { posterAsset: undefined }, { width: 0 }, { width: Infinity }, { height: -1 }, { height: NaN },
    { keyframeAssets: 'still' }, { keyframeAssets: [''] }, { keyframeAssets: [3] }, { keyframeAssets: ['a', 'a'] },
    { keyframeAssets: ['sky'] }, { keyframeAssets: Array.from({ length: 9 }, (_, i) => String(i)) },
    { durationSec: 0 }, { durationSec: -1 }, { durationSec: Infinity }, { posterTimeSec: -1 }, { posterTimeSec: NaN },
  ]) {
    const video = { ...source, ...patch }
    expect(readDraft([clip], context(video as DraftVideo)).ok, JSON.stringify(patch)).toBe(false)
    const { width, height, ...rest } = video
    const item = { ...stored, ...rest, sourceWidth: width, sourceHeight: height }
    expect(parseProposal({ ...makeProposal([]), items: [item] }), JSON.stringify(patch)).toBeNull()
  }
})

it('checks caption, name, placement and fields and restricts Stash to one addition', () => {
  for (const patch of [{ caption: 1 }, { name: '#v' }, { place: { below: '#later' } }, { extra: true }]) {
    expect(readDraft([{ ...clip, ...patch }], context()).ok).toBe(false)
    expect(parseProposal({ ...makeProposal([]), items: [{ ...stored, ...patch }] })).toBeNull()
  }
  expect(readDraft([{ ...clip, caption: '   ' }], context()).ok).toBe(false)
  expect(readDraft([{ ...clip, asset: 'injected' }], context()).ok).toBe(false)
  expect(parseProposal(makeProposal([stored, { ...stored, n: 2 }], { inbox }))).toBeNull()
  expect(parseProposal(makeProposal([stored], { inbox, literalCapture: true }))).toBeNull()
  expect(parseProposal(makeProposal([{ ...stored, outcome: { state: 'rejected', at: 1, made: 'v' } }]))).toBeNull()
})

it('previews the accepted video and caption and preserves all assets in v5 and the board file', () => {
  const p = proposal([{ ...clip, caption: '**Sky** study' }])
  const [row] = resolveItems(p.items, p, empty, sizer, makeIdGen())
  expect(row).toMatchObject({
    kind: 'add-video', box: { left: 0, top: 0, right: 480, bottom: 270 },
    record: { id: 'new-1', type: 'video', assetId: 'sky', posterAssetId: 'cover', keyframeAssetIds: ['dawn', 'noon'],
      sourceWidth: 960, sourceHeight: 540, scaleX: 0.5, scaleY: 0.5, durationSec: 12.5, posterTimeSec: 0 },
    caption: { captionOf: 'new-1', text: 'Sky study', width: 480, top: 270 + captionGap(24), drawnHeight: 32 },
  })
  if (row?.kind !== 'add-video') throw Error('Expected a video')
  const result = acceptRows(empty, p, [1], sizer, makeIdGen())
  expect(result).toMatchObject({ applied: [1], notApplied: [], made: [{ n: 1, id: 'new-1' }] })
  expect(result.board.objects).toStrictEqual([row.record, row.caption])
  expect(nameOf(row.record, result.board)).toBe('“Sky study”')
  expect(referencedAssetIds(result.board.objects)).toEqual(new Set(['sky', 'cover', 'dawn', 'noon']))
  expect(serializeDoc(makeDraftContext(result.board).board).version).toBe(5)
  const file = writeBoardFile(result.board, { id: 'b', savedBy: 'desk' })
  expect(file).not.toBeNull()
  const read = readBoardFile(file!)
  expect(read.ok && read.board).toStrictEqual(result.board)
})

it('fits the freeform interior and follows a named video below and beside, accepting only dependencies', () => {
  const p = proposal([
    { kind: 'add-frame', name: 'f', title: 'Sky', width: 288, height: 500 },
    { ...clip, name: 'v', place: { in: '#f' } },
    { ...clip, place: { below: '#v' } },
    { ...clip, place: { beside: '#v' } },
  ])
  const [, first, below, beside] = resolveItems(p.items, p, empty, sizer, makeIdGen())
  expect(first).toMatchObject({ dependsOn: [1], record: { frameId: 'new-1', scaleX: 0.25, scaleY: 0.25, left: PLACE_GAP, top: PLACE_GAP } })
  expect(below).toMatchObject({ dependsOn: [2], record: { top: 135 + 2 * PLACE_GAP, scaleX: 0.25, scaleY: 0.25 } })
  expect(beside).toMatchObject({ dependsOn: [2], record: { left: 240 + 2 * PLACE_GAP, scaleX: 0.5 } })
  const result = acceptRows(empty, p, [3], sizer, makeIdGen())
  expect(result.applied).toEqual([1, 2, 3])
  expect(result.made).toEqual([{ n: 1, id: 'new-1' }, { n: 2, id: 'new-2' }, { n: 3, id: 'new-3' }])
})

it('moves past an obstacle when only the caption would overlap it', () => {
  const title = { kind: 'add-text', words: 'Title', left: 0, top: 0, width: 480, name: 'title' }
  const obstacle = { kind: 'add-text', words: 'Notes', left: 0, top: 350 }
  const video = { ...clip, place: { below: '#title' } }
  function topOf(row: unknown) {
    const p = proposal([title, obstacle, row])
    const result = acceptRows(empty, p, [1, 2, 3], sizer, makeIdGen())
    return result.board.objects.find(o => o.type === 'video')?.top
  }
  expect(topOf(video)).toBe(32 + PLACE_GAP)
  expect(topOf({ ...video, caption: 'Dawn' })).toBe(350 + 32 + PLACE_GAP)
})

it.each(['column', 'masonry'])('keeps a video and caption together in %s layout, including after #v', layout => {
  const p = proposal([
    { kind: 'add-frame', name: 'f', title: 'Clips', layout, width: 524, ...(layout === 'masonry' && { columns: 2 }) },
    { ...clip, name: 'v', caption: 'Sky', place: { in: '#f' } },
    { kind: 'add-text', words: 'Last', place: { in: '#f' } },
    { ...clip, place: { in: '#f', after: '#v' } },
  ])
  const [, first, , next] = resolveItems(p.items, p, empty, sizer, makeIdGen())
  if (first?.kind !== 'add-video' || next?.kind !== 'add-video') throw Error('Expected both videos')
  const width = layout === 'column' ? 492 : 240
  expect(first.record).toMatchObject({ left: LAYOUT_PAD, top: LAYOUT_PAD, frameId: 'new-1' })
  expect(first.box.right - first.box.left).toBeCloseTo(width, 2)
  expect(first.caption).toMatchObject({ captionOf: first.record.id, frameId: 'new-1', width, top: LAYOUT_PAD + width * 9 / 16 + captionGap(24) })
  expect(next.dependsOn).toEqual([1, 2])
  if (layout === 'column') expect(next.record.top).toBe(first.caption!.top + 32 + LAYOUT_GAP)
  else expect(next.record).toMatchObject({ column: 1, left: LAYOUT_PAD + width + LAYOUT_GAP })
  const { board, applied } = acceptRows(empty, p, [1, 2, 3, 4], sizer, makeIdGen())
  expect(applied).toEqual([1, 2, 3, 4])
  expect(board.objects.filter(o => o.type !== 'text' || !o.captionOf)).toEqual([first.record, next.record, expect.objectContaining({ text: 'Last' })])
  expect(board.objects).toContainEqual(first.caption)
})

it('uses the capture id for the video, keeps the caption separate and refuses a second placement', () => {
  const p = proposal([{ ...clip, caption: 'Dawn' }], { inbox })
  const id = captureCardId(inbox)
  const result = acceptRows(empty, p, [1], sizer, makeIdGen())
  expect(result.made).toEqual([{ n: 1, id }])
  expect(result.board.objects).toMatchObject([{ id, type: 'video' }, { id: 'new-1', captionOf: id }])
  expect(acceptRows(result.board, p, [1], sizer, makeIdGen())).toEqual({
    board: result.board, applied: [], made: [], notApplied: [{ n: 1, why: 'This capture is already on this board.' }],
  })
})

it('names video references in the panel and follows accepted, missing and rejected videos', () => {
  const p = proposal([{ ...clip, name: 'v' }, { ...clip, caption: 'A **detail**', place: { below: '#v' } }])
  const first = p.items[0]!
  const next = p.items[1]!
  expect(itemWords(first)).toBe('adds a video wherever it fits')
  expect(proposedWords(first)).toBeUndefined()
  expect(itemWords(next)).toBe('adds a video with a caption below #v')
  expect(itemWords(next, changeRefs(p))).toBe('adds a video with a caption below change 1')
  expect(proposedWords(next)).toBe('A **detail**')
  expect(statusOf(next, p, empty, () => null)).toEqual({ state: 'pending' })
  const { board, made } = acceptRows(empty, p, [1], sizer, makeIdGen())
  first.outcome = { state: 'accepted', at: 1, made: made[0]!.id }
  expect(parseProposal(p)).toStrictEqual(p)
  expect(statusOf(first, p, board, () => null)).toEqual({ state: 'accepted' })
  expect(statusOf(next, p, board, () => null)).toEqual({ state: 'pending' })
  expect(nameOf(board.objects[0]!, board, new Map([['sky', 'sky.webm']]))).toBe('sky.webm')
  expect(resolveItems([next], p, board, sizer, makeIdGen('later'))[0]).toMatchObject({ record: { top: 270 + PLACE_GAP } })
  const note = 'the video is gone, so this goes beside everything else.'
  expect(statusOf(next, p, empty, () => null)).toEqual({ state: 'pending', note })
  first.outcome = { state: 'rejected', at: 1 }
  expect(statusOf(next, p, empty, () => null)).toEqual({ state: 'pending', note })
  expect(resolveItems([next], p, empty, sizer, makeIdGen())[0]).toMatchObject({ fallbackNote: note })
})
