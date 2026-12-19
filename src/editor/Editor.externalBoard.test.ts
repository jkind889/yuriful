// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import type { ObjectRecord, StoredAsset } from '../model/types.ts'
import type { BoardStore, LoadedBoard } from '../persistence/boardStore.ts'
import { Editor } from './Editor.ts'
import { SETTLE_ON_LEAVE } from './settleOnLeave.ts'
import { deferred, FakeAssets, FakeCardMeasurer, stubTextLayout } from './testing/fakes.ts'
import { canvasOf, press, release } from './testing/drive.ts'

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

const change = { type: 'board-changed', boardId: 'a', boardFile: 'New.board.jsonl', rev: 'new' } as const
const text = (id: string): ObjectRecord => ({ id, type: 'text', text: id, left: 10, top: 20, angle: 0, width: 100, fontSize: 16 })
const pic: ObjectRecord = { id: 'p', type: 'image', assetId: 'photo', left: 50, top: 100, angle: 0, scaleX: 1, scaleY: 1 }
const asset = (id: string, type = 'image/png'): StoredAsset => ({ id, name: id, type, bytes: new ArrayBuffer(1) })
const board = (title: string, objects: ObjectRecord[] = []): LoadedBoard => ({
  doc: { ...createEmptyDoc(), title, objects }, token: { kind: 'rev', rev: title }, assets: new Map(), agentBoard: true,
})

let editor: Editor
let assets: FakeAssets
const reload = vi.fn<NonNullable<BoardStore['reloadExternal']>>()
const save = vi.fn<BoardStore['save']>()
const toggle = vi.fn<NonNullable<BoardStore['setDirectEdits']>>()
const settle = () => vi.advanceTimersByTimeAsync(0)

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const restore = stubTextLayout()
  const host = document.createElement('div')
  document.body.append(host)
  assets = new FakeAssets(new Set(['broken']))
  const store: BoardStore = {
    load: async () => board('Old', [text('keep'), text('remove')]),
    isBoard: id => id === 'a', reloadExternal: reload.mockReset().mockResolvedValue(null),
    save: save.mockReset().mockResolvedValue({ kind: 'rev', rev: 'saved' }), saveView: vi.fn(),
    setDirectEdits: toggle.mockReset(), pruneAssets: vi.fn().mockResolvedValue(undefined),
  }
  editor = new Editor(host, store, assets, undefined, { measurer: new FakeCardMeasurer() })
  await editor.init()
  return restore
})

afterEach(() => {
  editor.dispose()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('keeps the view and surviving selection, then undoes the live edit against its revision without saving on receipt', async () => {
  editor.selectLayer('keep')
  editor.selectLayer('remove', { toggle: true })
  const next = board('New', [text('keep'), pic, {
    ...pic, id: 'v', type: 'video', assetId: 'clip', posterAssetId: 'poster', keyframeAssetIds: ['still'],
    sourceWidth: 100, sourceHeight: 50, durationSec: 1,
  }])
  next.directEdits = true
  next.doc.appearance = { style: { background: '#e9f2fa', pattern: 'grid', patternColor: '#c2d6e7' } }
  next.doc.frames = [{ id: 'f', name: 'Images', left: 0, top: 0, width: 400, height: 200 }]
  next.doc.wires = [{ id: 'w', fromFrameId: 'keep', fromEdge: 'right', toFrameId: 'p', toEdge: 'left' }]
  for (const media of [asset('photo'), asset('clip', 'video/webm'), asset('poster'), asset('still')]) next.assets.set(media.id, media)
  const wait = assets.hold('photo')
  reload.mockResolvedValue(next)
  editor.externalBoardChanged(change)
  await settle()
  editor.zoomBy(2)
  const viewport = editor.getViewport()
  wait.resolve()
  await vi.advanceTimersByTimeAsync(1000)
  expect(editor.liveView()).toMatchObject({ selectedIds: ['keep'], viewport, busy: false })
  expect(editor.getState()).toMatchObject({ title: 'New', objectCount: 4, appearance: next.doc.appearance, directEdits: true, canUndo: true, save: { kind: 'saved' } })
  expect(assets.loaded.sort()).toEqual(['clip', 'photo', 'poster', 'still'])
  expect(save).not.toHaveBeenCalled()
  editor.undo()
  await vi.advanceTimersByTimeAsync(1000)
  const [doc, expected, , entry] = save.mock.calls[0]!
  expect(expected).toEqual(next.token)
  expect(entry?.base).toEqual(next.token)
  expect(doc.objects.map(o => o.id)).toEqual(['keep', 'remove'])
  expect(doc.title).toBe('New')
  expect(doc.viewport).toEqual(viewport)
  editor.redo()
  await vi.advanceTimersByTimeAsync(1000)
  expect(save.mock.calls[1]?.[0]).toMatchObject({ frames: next.doc.frames, wires: next.doc.wires })
  editor.selectLayer('p')
  editor.startCrop()
  expect(editor.liveView()?.busy).toBe(true)
  editor.externalBoardChanged(change)
  await settle()
  expect(reload).toHaveBeenCalledTimes(1)
})

it('serializes reads, coalesces bursts and keeps a later toggle while decoding', async () => {
  const gate = deferred<LoadedBoard>()
  reload.mockReturnValueOnce(gate.promise).mockResolvedValueOnce(board('Latest'))
  editor.externalBoardChanged(change)
  editor.externalBoardChanged({ ...change, boardFile: 'Middle' })
  editor.externalBoardChanged({ ...change, boardFile: 'Latest' })
  expect(reload).toHaveBeenCalledTimes(1)
  gate.resolve(board('New'))
  await settle()
  expect(reload.mock.calls.map(([name]) => name)).toEqual([change.boardFile, 'Latest'])
  expect(editor.getState().title).toBe('Latest')
  reload.mockResolvedValueOnce(board('New'))
  editor.externalBoardChanged(change)
  editor.externalBoardChanged({ ...change, rev: undefined, directEdits: true })
  await settle()
  expect(editor.getState()).toMatchObject({ title: 'New', directEdits: true })
})

it('reports field focus and gestures immediately, and skips other boards, dirty, saving and failed saves', async () => {
  const field = document.createElement('input')
  field.setAttribute(SETTLE_ON_LEAVE, '')
  document.body.append(field)
  const busy: Array<boolean | undefined> = []
  editor.subscribe(() => busy.push(editor.liveView()?.busy))
  field.focus()
  editor.externalBoardChanged(change)
  await settle()
  field.blur()
  expect(busy).toEqual([true, false])
  editor.externalBoardChanged({ ...change, boardId: 'other' })
  const canvas = canvasOf(editor)
  const drag = press(canvas, canvas.objects[0]!)
  expect(editor.liveView()?.busy).toBe(true)
  editor.externalBoardChanged(change)
  await settle()
  release(canvas, drag)
  await settle()
  const gate = deferred<never>()
  save.mockReturnValueOnce(gate.promise)
  editor.setTitle('Mine')
  editor.externalBoardChanged(change)
  await vi.advanceTimersByTimeAsync(600)
  expect(editor.getState().save.kind).toBe('saving')
  editor.externalBoardChanged(change)
  gate.reject(new Error('disk full'))
  await settle()
  expect(editor.getState().save.kind).toBe('error')
  editor.externalBoardChanged(change)
  expect(reload).not.toHaveBeenCalled()
  expect(editor.getState().title).toBe('Mine')
})

it('leaves the scene and save base intact on failed decode or when an edit starts during decode', async () => {
  const bad = board('Broken', [{ ...pic, assetId: 'broken' }])
  bad.assets.set('broken', asset('broken'))
  const next = board('New', [pic])
  next.assets.set('photo', asset('photo'))
  reload.mockResolvedValueOnce(bad).mockResolvedValueOnce(next)
  editor.externalBoardChanged(change)
  await settle()
  expect(editor.getState()).toMatchObject({ title: 'Old', objectCount: 2, canUndo: false, readOnly: null })
  const gate = assets.hold('photo')
  editor.externalBoardChanged(change)
  await settle()
  editor.setTitle('Mine')
  gate.resolve()
  await vi.advanceTimersByTimeAsync(600)
  expect(editor.getState()).toMatchObject({ title: 'Mine', objectCount: 2, canUndo: false, readOnly: null })
  expect(save.mock.calls[0]?.[1]).toEqual({ kind: 'rev', rev: 'Old' })
})

it('synchronizes toggles while editing and clears the busy flag after a refusal', async () => {
  editor.setTitle('Mine')
  editor.externalBoardChanged({ ...change, rev: undefined, directEdits: true })
  expect(editor.getState().directEdits).toBe(true)
  expect(reload).not.toHaveBeenCalled()
  toggle.mockRejectedValueOnce(new Error('Board is busy.'))
  const attempt = editor.setDirectEdits(false)
  expect(editor.getState().directEditsBusy).toBe(true)
  expect(await editor.setDirectEdits(true)).toBe(false)
  expect(await attempt).toBe(false)
  expect(toggle).toHaveBeenCalledTimes(1)
  expect(editor.getState()).toMatchObject({ directEdits: true, directEditsBusy: false, notice: { message: 'Board is busy.' } })
})
