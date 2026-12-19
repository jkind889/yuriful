/**
 * Rule tests for Step 7a live proposal status and item naming (docs/agent-canvas-slice-7-plan.md,
 * rules A3, A6 to A10, A25, A26, P9, P10). Written before the implementation.
 */
import { describe, expect, it } from 'vitest'
import type { BoardState } from '../ops.ts'
import {
  clone,
  createRng,
  generateSequence,
  makeBoard,
  makeCaption,
  makeCompactText,
  makeFrame,
  makeImage,
  makeWire,
} from '../opsRules.testkit.ts'
import type { ImageRecord, TextRecord } from '../types.ts'
import { readDraft } from './draft.ts'
import {
  generateValidDraft,
  makeDraftContext,
  makeProposal,
  makeProposalBoard,
  markdownOfText,
  randomEdit,
} from './proposals.testkit.ts'
import type { RandomEditResult } from './proposals.testkit.ts'
import { nameOf, statusOf } from './status.ts'
import type { DeleteItem, MoveItem, ProposalItem, ResizeItem } from './types.ts'

const noNotes = () => null

// ---- A10: how a thing is named in a sentence -----------------------------------------------

describe('A10: nameOf formats frames, texts and images with optional label codes', () => {
  it('A10: names a frame by its name in curly quotes, with its label code when present', () => {
    const fCoded = makeFrame('f1', { name: 'Sleeves', code: 'F3' })
    const fPlain = makeFrame('f2', { name: 'Notes' })
    const fBlank = makeFrame('f3', { name: '   ' })
    const board = makeBoard({ frames: [fCoded, fPlain, fBlank] })

    expect(nameOf(fCoded, board)).toBe('“Sleeves” (F3)')
    expect(nameOf(fPlain, board)).toBe('“Notes”')
    expect(nameOf(fBlank, board)).toBe('“Frame”')
  })

  it('A10: names a text by its first line cut at 30 characters in curly quotes, with its label code when present', () => {
    const tShort = makeCompactText('t1', { text: 'Pressing notes\nSecond line', code: 'GQ' })
    const tNoCode = makeCompactText('t2', { text: 'Sleeve ideas' })
    const tLong = makeCompactText('t3', { text: 'Warm grain on the cover like a photo left in the sun', code: 'H7' })
    const board = makeBoard({ objects: [tShort, tNoCode, tLong] })

    expect(nameOf(tShort, board)).toBe('“Pressing notes” (GQ)')
    expect(nameOf(tNoCode, board)).toBe('“Sleeve ideas”')
    expect(nameOf(tLong, board)).toBe(`“${'Warm grain on the cover like a photo left in the sun'.slice(0, 30)}” (H7)`)
  })

  it('A10: names an image by its caption’s first line when captioned, else its file name, with label code when present', () => {
    const imgCapCoded = makeImage('i1', { assetId: 'cover.png', code: 'K4' })
    const cap1 = makeCaption('c1', 'i1', { text: 'Blue sleeve\nBack notes' })
    const imgCapPlain = makeImage('i2', { assetId: 'inner.png' })
    const cap2 = makeCaption('c2', 'i2', { text: 'Inner sleeve shot for the gatefold pressing' })
    const imgRawCoded = makeImage('i3', { assetId: 'back.jpg', code: 'M7' })
    const imgRawPlain = makeImage('i4', { assetId: 'spine.webp' })
    const board = makeBoard({ objects: [imgCapCoded, cap1, imgCapPlain, cap2, imgRawCoded, imgRawPlain] })

    expect(nameOf(imgCapCoded, board)).toBe('“Blue sleeve” (K4)')
    expect(nameOf(imgCapPlain, board)).toBe(`“${'Inner sleeve shot for the gatefold pressing'.slice(0, 30)}”`)
    expect(nameOf(imgRawCoded, board)).toBe('back.jpg (M7)')
    expect(nameOf(imgRawPlain, board)).toBe('spine.webp')
  })
})

// ---- A6/A7/A8: full field-group grid for every kind with saw -------------------------------

describe('A6/A7/A8: out-of-date field-group grid and exact sentences', () => {
  it('A7: decided items always return accepted or rejected regardless of board edits', () => {
    const { board } = makeProposalBoard()
    const accepted: ProposalItem = { n: 1, kind: 'delete', item: 'i2', saw: board.objects.find((o) => o.id === 'i2')!, outcome: { state: 'accepted', at: 100 } }
    const rejected: ProposalItem = { n: 2, kind: 'delete', item: 'i1', saw: board.objects.find((o) => o.id === 'i1')!, outcome: { state: 'rejected', at: 200 } }
    const proposal = makeProposal([accepted, rejected])
    const empty = makeBoard()

    expect(statusOf(accepted, proposal, empty, noNotes)).toEqual({ state: 'accepted' })
    expect(statusOf(rejected, proposal, empty, noNotes)).toEqual({ state: 'rejected' })
  })

  it('A6/A7/A8: move — out of date only on target position group, locked, target gone, or place gone', () => {
    const { board, notes, images } = makeProposalBoard()
    const read = readDraft([{ kind: 'move', items: ['t1'], place: { in: 'f1' } }], makeDraftContext(board, notes, images))
    expect(read.ok).toBe(true)
    if (!read.ok) return
    const item = read.items[0] as MoveItem
    const proposal = makeProposal([item])
    const name = '“Pressing notes” (GQ)'

    // Unchanged -> pending
    expect(statusOf(item, proposal, board, (f) => notes.get(f) ?? null)).toEqual({ state: 'pending' })

    // Position group changes: position, angle, size
    const moved = clone(board)
    ;(moved.objects.find((o) => o.id === 't1') as TextRecord).left += 20
    expect(statusOf(item, proposal, moved, noNotes)).toEqual({ state: 'out-of-date', why: `${name} was moved since.` })

    const turned = clone(board)
    ;(turned.objects.find((o) => o.id === 't1') as TextRecord).angle = 15
    expect(statusOf(item, proposal, turned, noNotes)).toEqual({ state: 'out-of-date', why: `${name} was turned since.` })

    for (const [label, mutate] of [
      ['width', (t: TextRecord) => { t.width += 40 }],
      ['height', (t: TextRecord) => { t.height = 180 }],
      ['minHeight', (t: TextRecord) => { t.minHeight = 90 }],
      ['fontSize', (t: TextRecord) => { t.fontSize = 28 }],
    ] as const) {
      const b = clone(board)
      mutate(b.objects.find((o) => o.id === 't1') as TextRecord)
      expect(statusOf(item, proposal, b, noNotes), `text ${label}`).toEqual({ state: 'out-of-date', why: `${name} was resized since.` })
    }

    // Sentence priority: size > angle > position
    const allThree = clone(board)
    const tAll = allThree.objects.find((o) => o.id === 't1') as TextRecord
    tAll.left += 10
    tAll.angle = 30
    tAll.width += 50
    expect(statusOf(item, proposal, allThree, noNotes)).toEqual({ state: 'out-of-date', why: `${name} was resized since.` })

    const angleAndPos = clone(board)
    const tAP = angleAndPos.objects.find((o) => o.id === 't1') as TextRecord
    tAP.top += 10
    tAP.angle = 20
    expect(statusOf(item, proposal, angleAndPos, noNotes)).toEqual({ state: 'out-of-date', why: `${name} was turned since.` })

    // Other A6 groups (Words, Look, uncompared) do NOT put move out of date
    const wordsEdited = clone(board)
    ;(wordsEdited.objects.find((o) => o.id === 't1') as TextRecord).text = 'Completely different words'
    expect(statusOf(item, proposal, wordsEdited, noNotes)).toEqual({ state: 'pending' })

    const lookEdited = clone(board)
    const tLook = lookEdited.objects.find((o) => o.id === 't1') as TextRecord
    tLook.color = '#8c3b2b'
    tLook.font = 'serif'
    tLook.align = 'center'
    delete tLook.surface
    expect(statusOf(item, proposal, lookEdited, noNotes)).toEqual({ state: 'pending' })

    const uncompared = clone(board)
    const tUnc = uncompared.objects.find((o) => o.id === 't1') as TextRecord
    tUnc.code = 'YY'
    tUnc.frameId = 'f1'
    tUnc.drawnHeight = 95
    expect(statusOf(item, proposal, uncompared, noNotes)).toEqual({ state: 'pending' })

    // Locked since (A8)
    const locked = clone(board)
    ;(locked.objects.find((o) => o.id === 't1') as TextRecord).locked = true
    expect(statusOf(item, proposal, locked, noNotes)).toEqual({ state: 'out-of-date', why: `${name} was locked since.` })

    // Target gone
    const goneTarget = clone(board)
    goneTarget.objects = goneTarget.objects.filter((o) => o.id !== 't1')
    expect(statusOf(item, proposal, goneTarget, noNotes)).toEqual({ state: 'out-of-date', why: `${name} is gone.` })

    // Destination frame gone
    const goneFrame = clone(board)
    goneFrame.frames = goneFrame.frames.filter((f) => f.id !== 'f1')
    expect(statusOf(item, proposal, goneFrame, noNotes)).toEqual({ state: 'out-of-date', why: 'The frame is gone.' })

    // Destination frame moved -> still pending (A7)
    const movedFrame = clone(board)
    movedFrame.frames.find((f) => f.id === 'f1')!.left += 100
    expect(statusOf(item, proposal, movedFrame, noNotes)).toEqual({ state: 'pending' })
  })

  it('A7: move beside/below another item — place reference gone is out of date, place reference moved is still pending', () => {
    const { board, notes, images } = makeProposalBoard()
    const read = readDraft([{ kind: 'move', items: ['i2'], place: { below: 'i1' } }], makeDraftContext(board, notes, images))
    expect(read.ok).toBe(true)
    if (!read.ok) return
    const item = read.items[0]!
    const proposal = makeProposal([item])

    // Moving i1 (the place reference) is NOT out of date
    const refMoved = clone(board)
    refMoved.objects.find((o) => o.id === 'i1')!.left += 60
    expect(statusOf(item, proposal, refMoved, noNotes)).toEqual({ state: 'pending' })

    // Deleting i1 (the place reference) IS out of date
    const refGone = clone(board)
    refGone.objects = refGone.objects.filter((o) => o.id !== 'i1' && o.id !== 'c1')
    expect(statusOf(item, proposal, refGone, noNotes)).toEqual({ state: 'out-of-date', why: '“Blue sleeve” (K4) is gone.' })
  })

  it('A6/A7/A8: resize on an image — position group (including crop), picture/uncompared survive, locked and gone fail', () => {
    const { board, notes, images } = makeProposalBoard()
    const read = readDraft([{ kind: 'resize', item: 'i1', times: 1.5 }], makeDraftContext(board, notes, images))
    expect(read.ok).toBe(true)
    if (!read.ok) return
    const item = read.items[0] as ResizeItem
    const proposal = makeProposal([item])
    const name = '“Blue sleeve” (K4)'

    // Image position group: scaleX, scaleY, crop -> resized; angle -> turned; left/top -> moved
    for (const [label, mutate, why] of [
      ['scaleX', (im: ImageRecord) => { im.scaleX = 0.8 }, `${name} was resized since.`],
      ['scaleY', (im: ImageRecord) => { im.scaleY = 0.8 }, `${name} was resized since.`],
      ['crop', (im: ImageRecord) => { im.crop = { x: 10, y: 10, width: 200, height: 150 } }, `${name} was resized since.`],
      ['angle', (im: ImageRecord) => { im.angle = 25 }, `${name} was turned since.`],
      ['top', (im: ImageRecord) => { im.top += 30 }, `${name} was moved since.`],
    ] as const) {
      const b = clone(board)
      mutate(b.objects.find((o) => o.id === 'i1') as ImageRecord)
      expect(statusOf(item, proposal, b, noNotes), label).toEqual({ state: 'out-of-date', why })
    }

    // Priority: crop + angle + left -> resized
    const combo = clone(board)
    const imCombo = combo.objects.find((o) => o.id === 'i1') as ImageRecord
    imCombo.left += 15
    imCombo.angle = 45
    imCombo.crop = { x: 0, y: 0, width: 300, height: 200 }
    expect(statusOf(item, proposal, combo, noNotes)).toEqual({ state: 'out-of-date', why: `${name} was resized since.` })

    // Picture group and uncompared fields do NOT put resize out of date
    const replaced = clone(board)
    const imRep = replaced.objects.find((o) => o.id === 'i1') as ImageRecord
    imRep.assetId = 'other.png'
    imRep.sourceWidth = 800
    imRep.sourceHeight = 600
    imRep.frameId = 'f2'
    imRep.code = 'AA'
    expect(statusOf(item, proposal, replaced, noNotes)).toEqual({ state: 'pending' })

    // Locked since
    const locked = clone(board)
    ;(locked.objects.find((o) => o.id === 'i1') as ImageRecord).locked = true
    expect(statusOf(item, proposal, locked, noNotes)).toEqual({ state: 'out-of-date', why: `${name} was locked since.` })

    // Target gone
    const gone = clone(board)
    gone.objects = gone.objects.filter((o) => o.id !== 'i1' && o.id !== 'c1')
    expect(statusOf(item, proposal, gone, noNotes)).toEqual({ state: 'out-of-date', why: `${name} is gone.` })
  })

  it('A6/A7/A8: words — survives position/look/uncompared edits; out of date on words edit (with yours), note file edit, lock, or deletion', () => {
    const { board, notes, images } = makeProposalBoard()
    const read = readDraft(
      [
        { kind: 'words', item: 't1', words: 'Pressing notes\nFixed typo' },
        { kind: 'words', item: 'tNote', words: 'Liner draft\n\nUpdated paragraph' },
      ],
      makeDraftContext(board, notes, images),
    )
    expect(read.ok).toBe(true)
    if (!read.ok) return
    const [textItem, noteItem] = read.items
    const proposal = makeProposal(read.items)
    const noteLookup = (f: string) => notes.get(f) ?? null

    // Position, Look, uncompared edits leave words pending
    const restyledAndMoved = clone(board)
    const t = restyledAndMoved.objects.find((o) => o.id === 't1') as TextRecord
    t.left += 50
    t.width += 60
    t.angle = 10
    t.color = '#8c3b2b'
    t.font = 'mono'
    t.align = 'right'
    delete t.surface
    t.frameId = 'f1'
    t.code = 'QQ'
    t.drawnHeight = 140
    expect(statusOf(textItem!, proposal, restyledAndMoved, noteLookup)).toEqual({ state: 'pending' })

    // Editing words puts it out of date with `yours`
    const edited = clone(board)
    ;(edited.objects.find((o) => o.id === 't1') as TextRecord).text = 'Pressing notes\nMy own revision'
    expect(statusOf(textItem!, proposal, edited, noteLookup)).toEqual({
      state: 'out-of-date',
      why: '“Pressing notes” (GQ) was edited since.',
      yours: markdownOfText(edited.objects.find((o) => o.id === 't1') as TextRecord),
    })

    // Editing a note card's file puts words out of date with `yours` from the file
    const editedNote = (f: string) => (f === 'Liner draft.md' ? 'Liner draft\n\nEdited outside' : null)
    expect(statusOf(noteItem!, proposal, board, editedNote)).toEqual({
      state: 'out-of-date',
      why: '“Liner draft” (N3) was edited since.',
      yours: 'Liner draft\n\nEdited outside',
    })

    // Note file deleted since -> out of date
    expect(statusOf(noteItem!, proposal, board, () => null).state).toBe('out-of-date')

    // Locked since
    const locked = clone(board)
    ;(locked.objects.find((o) => o.id === 't1') as TextRecord).locked = true
    expect(statusOf(textItem!, proposal, locked, noteLookup)).toEqual({
      state: 'out-of-date',
      why: '“Pressing notes” (GQ) was locked since.',
    })

    // Deleted
    const gone = clone(board)
    gone.objects = gone.objects.filter((o) => o.id !== 't1')
    expect(statusOf(textItem!, proposal, gone, noteLookup)).toEqual({
      state: 'out-of-date',
      why: '“Pressing notes” (GQ) is gone.',
    })
  })

  it('A6/A7/A8: delete — out of date on any compared group with exact group sentence and priority; survives uncompared fields', () => {
    const { board, notes, images } = makeProposalBoard()
    const read = readDraft(
      [
        { kind: 'delete', item: 'i1' },
        { kind: 'delete', item: 't1' },
        { kind: 'delete', item: 'tNote' },
      ],
      makeDraftContext(board, notes, images),
    )
    // T15: the caption is one thing with its picture, so its own delete is read in a proposal of its own.
    const capRead = readDraft([{ kind: 'delete', item: 'c1' }], makeDraftContext(board, notes, images))
    expect(read.ok && capRead.ok).toBe(true)
    if (!read.ok || !capRead.ok) return
    const [delImg, delText, delNote] = read.items as [DeleteItem, DeleteItem, DeleteItem]
    const delCap = capRead.items[0] as DeleteItem
    const proposal = makeProposal(read.items)
    const noteLookup = (f: string) => notes.get(f) ?? null

    // Uncompared fields never put delete out of date
    const uncompared = clone(board)
    const imU = uncompared.objects.find((o) => o.id === 'i1') as ImageRecord
    imU.code = 'AA'
    imU.frameId = 'f2'
    imU.sourceWidth = 999
    imU.sourceHeight = 888
    const tU = uncompared.objects.find((o) => o.id === 't1') as TextRecord
    tU.code = 'AC'
    tU.frameId = 'f1'
    tU.drawnHeight = 200
    expect(statusOf(delImg, proposal, uncompared, noteLookup)).toEqual({ state: 'pending' })
    expect(statusOf(delText, proposal, uncompared, noteLookup)).toEqual({ state: 'pending' })

    // Position group -> moved since
    const movedImg = clone(board)
    ;(movedImg.objects.find((o) => o.id === 'i1') as ImageRecord).left += 10
    expect(statusOf(delImg, proposal, movedImg, noteLookup)).toEqual({ state: 'out-of-date', why: '“Blue sleeve” (K4) was moved since.' })

    // Picture group -> picture was replaced since
    const replacedImg = clone(board)
    ;(replacedImg.objects.find((o) => o.id === 'i1') as ImageRecord).assetId = 'new-cover.png'
    expect(statusOf(delImg, proposal, replacedImg, noteLookup)).toEqual({
      state: 'out-of-date',
      why: '“Blue sleeve” (K4)\'s picture was replaced since.',
    })

    // Words group -> edited since (including note file edit)
    const editedText = clone(board)
    ;(editedText.objects.find((o) => o.id === 't1') as TextRecord).text = 'Pressing notes\nChanged'
    expect(statusOf(delText, proposal, editedText, noteLookup)).toEqual({ state: 'out-of-date', why: '“Pressing notes” (GQ) was edited since.' })
    expect(statusOf(delNote, proposal, board, (f) => (f === 'Liner draft.md' ? 'Edited outside' : null))).toEqual({
      state: 'out-of-date',
      why: '“Liner draft” (N3) was edited since.',
    })

    // Look group -> restyled since
    const restyledText = clone(board)
    ;(restyledText.objects.find((o) => o.id === 't1') as TextRecord).color = '#2f5d8a'
    expect(statusOf(delText, proposal, restyledText, noteLookup)).toEqual({
      state: 'out-of-date',
      why: '“Pressing notes” (GQ) was restyled since.',
    })

    // Caption group on a deleted caption -> out of date
    const movedCapSide = clone(board)
    ;(movedCapSide.objects.find((o) => o.id === 'c1') as TextRecord).captionSide = 'top'
    expect(statusOf(delCap, proposal, movedCapSide, noteLookup)).toEqual({
      state: 'out-of-date',
      why: '“Blue sleeve” (C7)\'s caption was changed since.',
    })

    // Priority: Position beats Words and Look; Words beats Look
    const posAndWords = clone(board)
    const tPW = posAndWords.objects.find((o) => o.id === 't1') as TextRecord
    tPW.left += 5
    tPW.text = 'Changed'
    tPW.color = '#8c3b2b'
    expect(statusOf(delText, proposal, posAndWords, noteLookup)).toEqual({ state: 'out-of-date', why: '“Pressing notes” (GQ) was moved since.' })

    const wordsAndLook = clone(board)
    const tWL = wordsAndLook.objects.find((o) => o.id === 't1') as TextRecord
    tWL.text = 'Changed'
    tWL.color = '#8c3b2b'
    expect(statusOf(delText, proposal, wordsAndLook, noteLookup)).toEqual({ state: 'out-of-date', why: '“Pressing notes” (GQ) was edited since.' })

    // Locked since & gone
    const locked = clone(board)
    ;(locked.objects.find((o) => o.id === 'i1') as ImageRecord).locked = true
    expect(statusOf(delImg, proposal, locked, noteLookup)).toEqual({ state: 'out-of-date', why: '“Blue sleeve” (K4) was locked since.' })

    const gone = clone(board)
    gone.objects = gone.objects.filter((o) => o.id !== 't1')
    expect(statusOf(delText, proposal, gone, noteLookup)).toEqual({ state: 'out-of-date', why: '“Pressing notes” (GQ) is gone.' })
  })

  it('A6/A7/A8: caption — out of date when image gone, locked, or caption words added/changed/deleted (with yours); survives image move/resize', () => {
    const { board, notes, images } = makeProposalBoard()
    const read = readDraft(
      [
        { kind: 'caption', image: 'i1', words: 'Proposed update' },
        { kind: 'caption', image: 'i2', words: 'Proposed new caption' },
      ],
      makeDraftContext(board, notes, images),
    )
    expect(read.ok).toBe(true)
    if (!read.ok) return
    const [capExisting, capNew] = read.items
    const proposal = makeProposal(read.items)

    // Moving/resizing/replacing image or changing captionSide leaves caption pending
    const movedImage = clone(board)
    const im1 = movedImage.objects.find((o) => o.id === 'i1') as ImageRecord
    im1.left += 50
    im1.scaleX = 0.9
    im1.assetId = 'other.png'
    ;(movedImage.objects.find((o) => o.id === 'c1') as TextRecord).captionSide = 'right'
    expect(statusOf(capExisting!, proposal, movedImage, noNotes)).toEqual({ state: 'pending' })

    // User edited existing caption words -> out of date with `yours`
    const editedCap = clone(board)
    ;(editedCap.objects.find((o) => o.id === 'c1') as TextRecord).text = 'My caption'
    expect(statusOf(capExisting!, proposal, editedCap, noNotes)).toEqual({
      state: 'out-of-date',
      why: '“My caption” (K4)\'s caption was changed since.',
      yours: 'My caption',
    })

    // User deleted existing caption -> out of date with empty `yours`
    const removedCap = clone(board)
    removedCap.objects = removedCap.objects.filter((o) => o.id !== 'c1')
    expect(statusOf(capExisting!, proposal, removedCap, noNotes)).toEqual({
      state: 'out-of-date',
      why: 'cover.png (K4)\'s caption was changed since.',
      yours: '',
    })

    // User wrote a caption on previously uncaptioned i2 -> out of date with `yours` (P9 row 8)
    const addedCap = clone(board)
    addedCap.objects.push(makeCaption('c2', 'i2', { text: 'My own caption' }))
    expect(statusOf(capNew!, proposal, addedCap, noNotes)).toEqual({
      state: 'out-of-date',
      why: '“My own caption” (M7)\'s caption was changed since.',
      yours: 'My own caption',
    })

    // Image locked or gone
    const locked = clone(board)
    ;(locked.objects.find((o) => o.id === 'i2') as ImageRecord).locked = true
    expect(statusOf(capNew!, proposal, locked, noNotes)).toEqual({ state: 'out-of-date', why: 'back.jpg (M7) was locked since.' })

    const gone = clone(board)
    gone.objects = gone.objects.filter((o) => o.id !== 'i2')
    expect(statusOf(capNew!, proposal, gone, noNotes)).toEqual({ state: 'out-of-date', why: 'back.jpg (M7) is gone.' })
  })

  it('A7: add-wire — out of date when a frame is gone or the same wire now exists; survives frame move', () => {
    const { board, notes, images } = makeProposalBoard()
    const read = readDraft([{ kind: 'add-wire', from: 'f2', to: 'f3' }], makeDraftContext(board, notes, images))
    expect(read.ok).toBe(true)
    if (!read.ok) return
    const item = read.items[0]!
    const proposal = makeProposal([item])

    const moved = clone(board)
    moved.frames.find((f) => f.id === 'f2')!.left += 80
    expect(statusOf(item, proposal, moved, noNotes)).toEqual({ state: 'pending' })

    const gone = clone(board)
    gone.frames = gone.frames.filter((f) => f.id !== 'f3')
    expect(statusOf(item, proposal, gone, noNotes)).toEqual({ state: 'out-of-date', why: 'The frame is gone.' })

    const dup = clone(board)
    dup.wires = [...(dup.wires ?? []), makeWire('w2', 'f2', 'f3')]
    expect(statusOf(item, proposal, dup, noNotes)).toEqual({ state: 'out-of-date', why: 'These frames are already joined.' })
  })
})

// ---- A9, A25, A26: fallback on gone/rejected place and dependent items ---------------------

describe('A9/A25/A26: addition fallbacks, dependent #name items and independent proposals', () => {
  it('A9/P10: addition whose place target is gone stays pending with the fallback note', () => {
    const { board, notes, images } = makeProposalBoard()
    const read = readDraft(
      [
        { kind: 'add-text', words: 'Under K4', place: { below: 'i1' } },
        { kind: 'add-image', file: '/tmp/hero.png', place: { beside: 't1' } },
        { kind: 'add-text', words: 'In Sleeves', place: { in: 'f1' } },
      ],
      makeDraftContext(board, notes, images),
    )
    expect(read.ok).toBe(true)
    if (!read.ok) return
    const proposal = makeProposal(read.items)

    const trimmed = clone(board)
    trimmed.objects = trimmed.objects.filter((o) => o.id !== 'i1' && o.id !== 'c1' && o.id !== 't1')
    trimmed.frames = trimmed.frames.filter((f) => f.id !== 'f1')

    expect(statusOf(read.items[0]!, proposal, trimmed, noNotes)).toEqual({
      state: 'pending',
      note: '“Blue sleeve” (K4) is gone, so this goes beside everything else.',
    })
    expect(statusOf(read.items[1]!, proposal, trimmed, noNotes)).toEqual({
      state: 'pending',
      note: '“Pressing notes” (GQ) is gone, so this goes beside everything else.',
    })
    expect(statusOf(read.items[2]!, proposal, trimmed, noNotes)).toEqual({
      state: 'pending',
      note: '“Sleeves” (F3) is gone, so this goes beside everything else.',
    })
  })

  it('A9/A26: when a #name frame is rejected, additions in it fall back while move and add-wire go out of date', () => {
    const { board, notes, images } = makeProposalBoard()
    const read = readDraft(
      [
        { kind: 'add-frame', title: 'References', name: 'refs' },
        { kind: 'add-text', words: 'Card in refs', place: { in: '#refs' } },
        { kind: 'move', items: ['i2'], place: { in: '#refs' } },
        { kind: 'add-wire', from: 'f1', to: '#refs' },
      ],
      makeDraftContext(board, notes, images),
    )
    expect(read.ok).toBe(true)
    if (!read.ok) return

    // While #refs is pending, all dependent items are pending with no fallback note
    const pendingProposal = makeProposal(clone(read.items))
    expect(statusOf(pendingProposal.items[1]!, pendingProposal, board, noNotes)).toEqual({ state: 'pending' })
    expect(statusOf(pendingProposal.items[2]!, pendingProposal, board, noNotes)).toEqual({ state: 'pending' })
    expect(statusOf(pendingProposal.items[3]!, pendingProposal, board, noNotes)).toEqual({ state: 'pending' })

    // Once #refs is rejected: addition falls back (A9); move & wire are out of date (A26)
    const rejectedItems = clone(read.items)
    rejectedItems[0]!.outcome = { state: 'rejected', at: 1_765_000_005_000 }
    const rejectedProposal = makeProposal(rejectedItems)

    expect(statusOf(rejectedProposal.items[1]!, rejectedProposal, board, noNotes)).toEqual({
      state: 'pending',
      note: '“References” is gone, so this goes beside everything else.',
    })
    expect(statusOf(rejectedProposal.items[2]!, rejectedProposal, board, noNotes)).toEqual({
      state: 'out-of-date',
      why: 'The frame was not added.',
    })
    expect(statusOf(rejectedProposal.items[3]!, rejectedProposal, board, noNotes)).toEqual({
      state: 'out-of-date',
      why: 'The frame was not added.',
    })
  })

  it('A25: two proposals are checked independently against the real board', () => {
    const { board, notes, images } = makeProposalBoard()
    const ctx = makeDraftContext(board, notes, images)
    const p1Res = readDraft([{ kind: 'resize', item: 'i1', times: 1.4 }], ctx)
    const p2Res = readDraft([{ kind: 'move', items: ['i1'], place: { in: 'f2' } }], ctx)
    expect(p1Res.ok && p2Res.ok).toBe(true)
    if (!p1Res.ok || !p2Res.ok) return
    const p2 = makeProposal(p2Res.items, { id: 'prop-2' })

    // After applying p1's resize on the board, p2's move of the same image is out of date.
    const afterP1 = clone(board)
    const im = afterP1.objects.find((o) => o.id === 'i1') as ImageRecord
    im.scaleX *= 1.4
    im.scaleY *= 1.4
    expect(statusOf(p2.items[0]!, p2, afterP1, noNotes)).toEqual({
      state: 'out-of-date',
      why: '“Blue sleeve” (K4) was resized since.',
    })
  })

  it('A3: statusOf and nameOf never mutate the board or proposal', () => {
    const { board, notes, images } = makeProposalBoard()
    const read = readDraft([{ kind: 'move', items: ['i2'], place: { in: 'f1' } }], makeDraftContext(board, notes, images))
    expect(read.ok).toBe(true)
    if (!read.ok) return
    const proposal = makeProposal(read.items)
    const boardSnap = clone(board)
    const propSnap = clone(proposal)

    statusOf(proposal.items[0]!, proposal, board, noNotes)
    nameOf(board.objects[0]!, board)
    expect(board).toEqual(boardSnap)
    expect(proposal).toEqual(propSnap)
  })
})

// ---- Seeded properties (200 seeds each, opsRules.testkit.ts boards) ------------------------

function expectedOutOfDateByEdit(item: ProposalItem, edit: RandomEditResult, boardBefore: BoardState): boolean {
  switch (item.kind) {
    case 'add-text':
    case 'add-image':
    case 'add-video':
    case 'add-frame':
    case 'add-wire':
      return false
    case 'move':
      return item.items.includes(edit.recordId) && (edit.group === 'position' || edit.group === 'locked')
    case 'resize':
      return item.item === edit.recordId && (edit.group === 'position' || edit.group === 'locked')
    case 'style':
      return item.item === edit.recordId && (edit.group === 'look' || edit.group === 'locked' || edit.field === 'fontSize' || edit.field === 'captionBackground')
    case 'words':
      return item.item === edit.recordId && (edit.group === 'words' || edit.group === 'locked')
    case 'delete': {
      if (item.item === edit.recordId) return edit.group !== 'none'
      // F1: a picture's unlocked caption goes with it, so its compared groups count too.
      const cap = boardBefore.objects.find((o) => o.type === 'text' && o.captionOf === item.item)
      return cap !== undefined && !cap.locked && edit.recordId === cap.id && edit.group !== 'none'
    }
    case 'caption': {
      if (edit.recordId === item.image && edit.group === 'locked') return true
      const cap = boardBefore.objects.find((o) => o.type === 'text' && o.captionOf === item.image)
      return cap !== undefined && edit.recordId === cap.id && (edit.group === 'words' || edit.group === 'locked')
    }
  }
}

describe('Seeded properties (200 seeds): readDraft + statusOf + randomEdit', () => {
  const images = new Map([['/tmp/a.png', { asset: 'a-1234.png', width: 800, height: 600 }]])

  it('A2/A4/A7: readDraft then statusOf on the same board is pending for every item (200 seeds)', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const rng = createRng(seed)
      const seq = generateSequence(seed, 3)
      const board = seq.steps[seq.steps.length - 1]!.after
      const draft = generateValidDraft(rng, board, images)
      const res = readDraft(draft, makeDraftContext(board, new Map(), images))
      expect(res.ok, `seed=${seed}: readDraft ok`).toBe(true)
      if (!res.ok) continue
      const proposal = makeProposal(res.items)
      for (const item of proposal.items) {
        expect(statusOf(item, proposal, board, noNotes), `seed=${seed} item ${item.n} (${item.kind})`).toEqual({ state: 'pending' })
      }
    }
  })

  it('A6/A7/A8: after a random A6 edit, exactly the items whose group was touched are out of date (200 seeds)', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const rng = createRng(seed + 10_000)
      const seq = generateSequence(seed, 4)
      const board = seq.steps[seq.steps.length - 1]!.after
      if (board.frames.length === 0 && board.objects.length === 0) continue

      const draft = generateValidDraft(rng, board, images)
      const res = readDraft(draft, makeDraftContext(board, new Map(), images))
      expect(res.ok, `seed=${seed}: readDraft ok`).toBe(true)
      if (!res.ok) continue
      const proposal = makeProposal(res.items)

      const edit = randomEdit(rng, board)
      for (const item of proposal.items) {
        const status = statusOf(item, proposal, edit.board, noNotes)
        const wantOutOfDate = expectedOutOfDateByEdit(item, edit, board)
        const ctx = `seed=${seed} item=${item.n}(${item.kind}) edited=${edit.recordId}.${edit.field}(${edit.group})`
        if (wantOutOfDate) {
          expect(status.state, ctx).toBe('out-of-date')
          if (status.state === 'out-of-date') expect(status.why.length, ctx).toBeGreaterThan(0)
        } else {
          expect(status.state, ctx).toBe('pending')
        }
      }
    }
  })
})

// ---- T1–T3: labels, image files and what an accepted addition made -------------------------

describe('T1–T3: names kept with the item, images named by file, and made', () => {
  function readOne(board: BoardState, draft: Parameters<typeof readDraft>[0], imageFiles?: ReadonlyMap<string, string | null>) {
    const { notes, images } = makeProposalBoard()
    const read = readDraft(draft, makeDraftContext(board, notes, images, imageFiles))
    if (!read.ok) throw new Error(read.refusals.join('; '))
    return makeProposal(read.items)
  }

  it('T1: a gone thing is named from the label kept with the item, though its caption went with it', () => {
    const { board } = makeProposalBoard()
    const proposal = readOne(board, [{ kind: 'move', items: ['i1'], place: { below: 'b1' } }])
    const after = clone(board)
    after.objects = after.objects.filter((o) => o.id !== 'i1' && o.id !== 'c1')
    expect(statusOf(proposal.items[0]!, proposal, after, noNotes)).toEqual({ state: 'out-of-date', why: '“Blue sleeve” (K4) is gone.' })
  })

  it('T1: without a label the live record names the thing, and without either its id does', () => {
    const { board } = makeProposalBoard()
    const proposal = readOne(board, [{ kind: 'move', items: ['i1'], place: { below: 'b1' } }])
    const item = proposal.items[0] as MoveItem
    const unlabelled: MoveItem = { ...item }
    delete unlabelled.labels
    const moved = clone(board)
    moved.objects = moved.objects.map((o) => (o.id === 'i1' ? { ...o, left: o.left + 50 } : o))
    // The label wins over the live record even after the caption is rewritten
    moved.objects = moved.objects.map((o) => (o.id === 'c1' && o.type === 'text' ? { ...o, text: 'Red sleeve' } : o))
    expect(statusOf(item, proposal, moved, noNotes)).toEqual({ state: 'out-of-date', why: '“Blue sleeve” (K4) was moved since.' })
    expect(statusOf(unlabelled, proposal, moved, noNotes)).toEqual({ state: 'out-of-date', why: '“Red sleeve” (K4) was moved since.' })
    const gone = clone(board)
    gone.objects = gone.objects.filter((o) => o.id !== 'i1' && o.id !== 'c1')
    expect(statusOf(unlabelled, proposal, gone, noNotes)).toEqual({ state: 'out-of-date', why: 'i1 is gone.' })
  })

  it('T1: a gone place of an addition is named from its label in the fallback note', () => {
    const { board } = makeProposalBoard()
    const proposal = readOne(board, [{ kind: 'add-text', words: 'Next to it', place: { beside: 'GQ' } }])
    const after = clone(board)
    after.objects = after.objects.filter((o) => o.id !== 't1')
    expect(statusOf(proposal.items[0]!, proposal, after, noNotes)).toEqual({
      state: 'pending',
      note: '“Pressing notes” (GQ) is gone, so this goes beside everything else.',
    })
  })

  it('T2: nameOf names an uncaptioned image by its file from imageFiles, and by its asset id without one', () => {
    const { board } = makeProposalBoard()
    const i2 = board.objects.find((o) => o.id === 'i2')!
    const files = new Map<string, string | null>([['back.jpg', 'Back cover.jpg'], ['cover.png', 'Cover.png']])
    expect(nameOf(i2, board, files)).toBe('Back cover.jpg (M7)')
    expect(nameOf(i2, board)).toBe('back.jpg (M7)')
    expect(nameOf(i2, board, new Map([['back.jpg', null]]))).toBe('back.jpg (M7)')
    // A caption still wins over the file
    expect(nameOf(board.objects.find((o) => o.id === 'i1')!, board, files)).toBe('“Blue sleeve” (K4)')
  })

  it('T2: statusOf names an unlabelled, uncaptioned image by its file when given imageFiles', () => {
    const { board } = makeProposalBoard()
    const proposal = readOne(board, [{ kind: 'resize', item: 'i2', times: 1.25 }])
    const item: ResizeItem = { ...(proposal.items[0] as ResizeItem) }
    delete item.labels
    const after = clone(board)
    after.objects = after.objects.map((o) => (o.id === 'i2' ? { ...o, top: o.top + 10 } : o))
    expect(statusOf(item, proposal, after, noNotes, new Map([['back.jpg', 'Back cover.jpg']]))).toEqual({
      state: 'out-of-date',
      why: 'Back cover.jpg (M7) was moved since.',
    })
  })

  it('T3: a #name of an accepted addition follows made; once that record is deleted the reference is gone', () => {
    const { board } = makeProposalBoard()
    const at = 1_765_000_000_900
    const proposal = makeProposal([
      { n: 1, kind: 'add-frame', title: 'Moodboard', name: 'mood', outcome: { state: 'accepted', at, made: 'fx' } },
      { n: 2, kind: 'add-text', words: 'Inside', place: { in: '#mood' } },
      { n: 3, kind: 'move', items: ['i2'], place: { in: '#mood' }, saw: { i2: positionSawOfRec(board, 'i2') } },
      { n: 4, kind: 'add-wire', from: '#mood', to: 'f1' },
    ])
    const withFrame = clone(board)
    withFrame.frames.push(makeFrame('fx', { name: 'Moodboard', left: 1400, top: 400, width: 400, height: 300 }))
    for (const item of proposal.items.slice(1)) {
      expect(statusOf(item, proposal, withFrame, noNotes), `item ${item.n}`).toEqual({ state: 'pending' })
    }
    // Deleted since: additions fall back (A9), a move or wire is out of date
    expect(statusOf(proposal.items[1]!, proposal, board, noNotes)).toEqual({
      state: 'pending',
      note: '“Moodboard” is gone, so this goes beside everything else.',
    })
    expect(statusOf(proposal.items[2]!, proposal, board, noNotes)).toEqual({ state: 'out-of-date', why: 'The frame is gone.' })
    expect(statusOf(proposal.items[3]!, proposal, board, noNotes)).toEqual({ state: 'out-of-date', why: 'The frame is gone.' })
  })
})

function positionSawOfRec(board: BoardState, id: string) {
  const rec = board.objects.find((o) => o.id === id)!
  return rec.type !== 'text'
    ? { kind: 'image' as const, left: rec.left, top: rec.top, angle: rec.angle, scaleX: rec.scaleX, scaleY: rec.scaleY }
    : { kind: 'text' as const, left: rec.left, top: rec.top, angle: rec.angle, width: rec.width, fontSize: rec.fontSize }
}

// ---- Fix round: F1 a deleted picture's caption, F2 a note card's unsaved words -----------------

describe('F1/F2: a delete notices its picture’s caption; a note card’s own words count', () => {
  function readOne(board: BoardState, draft: Parameters<typeof readDraft>[0], notes?: Map<string, string>) {
    const kit = makeProposalBoard()
    const read = readDraft(draft, makeDraftContext(board, notes ?? kit.notes, kit.images))
    if (!read.ok) throw new Error(read.refusals.join('; '))
    return makeProposal(read.items)
  }
  const edited = (board: BoardState, id: string, patch: Partial<TextRecord>) => {
    const out = clone(board)
    out.objects = out.objects.map((o) => (o.id === id ? ({ ...o, ...patch } as typeof o) : o))
    return out
  }

  it('a pending delete cannot discard a pin added afterwards', () => {
    const { board } = makeProposalBoard()
    const proposal = readOne(board, [{ kind: 'delete', item: 'i1' }])
    const image = board.objects.find(o => o.id === 'i1')!
    if (image.type !== 'image') throw Error('Missing picture')
    image.pins = [{ id: 'p', words: 'Keep this', region: { x: 0, y: 0, width: 12, height: 9 } }]
    expect(statusOf(proposal.items[0]!, proposal, board, noNotes).state).not.toBe('pending')
  })

  it('F1: a pending delete of a captioned picture goes out of date when the caption’s words, look, side, place or background change', () => {
    const { board } = makeProposalBoard()
    const proposal = readOne(board, [{ kind: 'delete', item: 'i1' }])
    const item = proposal.items[0]!
    expect(statusOf(item, proposal, board, noNotes)).toEqual({ state: 'pending' })
    const changes: Array<Partial<TextRecord>> = [
      { text: 'Red sleeve' },
      { color: '#8c3b2b' },
      { captionSide: 'top' },
      { captionPosition: 0.25 },
      { captionBackground: '#f4e6d8' },
      { left: 70 },
      { fontSize: 18 },
    ]
    for (const patch of changes) {
      expect(statusOf(item, proposal, edited(board, 'c1', patch), noNotes), JSON.stringify(patch)).toEqual({
        state: 'out-of-date',
        why: '“Blue sleeve” (K4)\'s caption was changed since.',
      })
    }
    // Uncompared fields do not count
    expect(statusOf(item, proposal, edited(board, 'c1', { drawnHeight: 33 }), noNotes)).toEqual({ state: 'pending' })
    expect(statusOf(item, proposal, edited(board, 'c1', { locked: true }), noNotes)).toEqual({
      state: 'out-of-date',
      why: '“Blue sleeve” (K4)\'s caption was locked since.',
    })
    const captionGone = clone(board)
    captionGone.objects = captionGone.objects.filter((o) => o.id !== 'c1')
    expect(statusOf(item, proposal, captionGone, noNotes)).toEqual({ state: 'out-of-date', why: '“Blue sleeve” (K4)\'s caption was changed since.' })
  })

  it('F1: a caption added since to a picture that had none puts its delete out of date', () => {
    const { board } = makeProposalBoard()
    const proposal = readOne(board, [{ kind: 'delete', item: 'i2' }])
    const withCaption = clone(board)
    withCaption.objects.push(makeCaption('c2', 'i2', { left: 40, top: 530 }))
    expect(statusOf(proposal.items[0]!, proposal, withCaption, noNotes)).toEqual({ state: 'out-of-date', why: 'back.jpg (M7)\'s caption was changed since.' })
  })

  it('F1: a caption locked when the proposal arrived is left behind by Accept, so changes to it do not matter', () => {
    const image = makeImage('im', { left: 0, top: 0, sourceWidth: 300, sourceHeight: 200 })
    const caption = makeCaption('cap', 'im', { locked: true, text: 'Kept' })
    const board = makeBoard({ objects: [image, caption] })
    const proposal = readOne(board, [{ kind: 'delete', item: 'im' }])
    expect(statusOf(proposal.items[0]!, proposal, edited(board, 'cap', { text: 'Changed' }), noNotes)).toEqual({ state: 'pending' })
  })

  it('F2: a words item on a note card goes out of date when the card’s own words change, though the file has not', () => {
    const { board, notes } = makeProposalBoard()
    const proposal = readOne(board, [{ kind: 'words', item: 'tNote', words: 'Liner draft\n\nNew second paragraph' }])
    const item = proposal.items[0]!
    const fileWords = (file: string) => notes.get(file) ?? null
    expect(statusOf(item, proposal, board, fileWords)).toEqual({ state: 'pending' })
    const typed = edited(board, 'tNote', { text: 'Liner draft\nSecond paragraph, typed' })
    expect(statusOf(item, proposal, typed, fileWords)).toEqual({
      state: 'out-of-date',
      why: '“Liner draft” (N3) was edited since.',
      yours: 'Liner draft\n\nSecond paragraph, typed',
    })
    // The file changed alone: yours is the file's words
    const fileChanged = (file: string) => (file === 'Liner draft.md' ? 'Liner draft\n\nSaved elsewhere' : null)
    expect(statusOf(item, proposal, board, fileChanged)).toEqual({ state: 'out-of-date', why: '“Liner draft” (N3) was edited since.', yours: 'Liner draft\n\nSaved elsewhere' })
    // Both changed, differently: yours is the card's
    expect(statusOf(item, proposal, typed, fileChanged)).toEqual({
      state: 'out-of-date',
      why: '“Liner draft” (N3) was edited since.',
      yours: 'Liner draft\n\nSecond paragraph, typed',
    })
  })

  it('F2: a delete of a note card goes out of date when the card’s own words change, though the file has not', () => {
    const { board, notes } = makeProposalBoard()
    const proposal = readOne(board, [{ kind: 'delete', item: 'tNote' }])
    const fileWords = (file: string) => notes.get(file) ?? null
    expect(statusOf(proposal.items[0]!, proposal, board, fileWords)).toEqual({ state: 'pending' })
    expect(statusOf(proposal.items[0]!, proposal, edited(board, 'tNote', { text: 'Liner draft\nTyped' }), fileWords)).toEqual({
      state: 'out-of-date',
      why: '“Liner draft” (N3) was edited since.',
    })
  })
})
