import { describe, expect, it } from 'vitest'
import { BOARD_FILE_FORMAT, readBoardFile, writeBoardFile } from './boardFile.ts'
import type { BoardFileMeta, ReadBoardFile } from './boardFile.ts'
import { parseDoc, serializeDoc } from './doc.ts'
import type { BoardState } from './ops.ts'
import {
  APPEARANCE_WITH_PRESETS, assertValidBoard, clone, createRng, generateSequence,
  loadFrozenReferencePairs, makeBoard, makeCompactText, makeFrame, makeFullBoard,
  makeImage, toBoardDoc,
} from './opsRules.testkit.ts'
import type { SeededSequence } from './opsRules.testkit.ts'
import type { ObjectRecord } from './types.ts'

const SEED_COUNT = 200
const STEPS_PER_SEED = 25
const META: BoardFileMeta = { id: 'board-11111111-2222-4333-8444-555555555555', savedBy: 'naky' }

const RECORD_KEY_PREFIX = [
  'kind', 'id', 'type', 'name', 'frameId', 'assetId', 'captionOf',
  'left', 'top', 'width', 'height', 'angle', 'scaleX', 'scaleY',
] as const
const RECORD_PREFIX_INDEX = new Map<string, number>(RECORD_KEY_PREFIX.map((k, i) => [k, i]))

let cachedSequences: SeededSequence[] | undefined
const getSeededSequences = (): SeededSequence[] =>
  (cachedSequences ??= Array.from({ length: SEED_COUNT }, (_, s) => generateSequence(s + 1, STEPS_PER_SEED)))

let cachedFrozenBoards: Promise<Array<{ label: string; board: BoardState }>> | undefined
function getFrozenBoards(): Promise<Array<{ label: string; board: BoardState }>> {
  return (cachedFrozenBoards ??= loadFrozenReferencePairs().then((pairs) => {
    const seen = new Set<BoardState>()
    const out: Array<{ label: string; board: BoardState }> = []
    for (const p of pairs) {
      for (const [tag, board] of [['a', p.a], ['b', p.b]] as const) {
        if (seen.has(board)) continue
        seen.add(board)
        out.push({ label: `${p.label} (${tag})`, board })
      }
    }
    return out
  }))
}

/** The exact board `parseDoc(serializeDoc(b))` produces, without `version` or `viewport`. */
function expectedStateOf(board: BoardState): BoardState {
  const doc = parseDoc(serializeDoc(toBoardDoc(board)))
  if (!doc) throw new Error('expected loadable board in test setup')
  return {
    title: doc.title,
    frames: doc.frames,
    objects: doc.objects,
    ...(doc.wires && doc.wires.length > 0 && { wires: doc.wires }),
    ...(doc.appearance && { appearance: doc.appearance }),
  }
}

function expectedRecordKeys(keys: readonly string[]): string[] {
  const prefixed = keys
    .filter((k) => RECORD_PREFIX_INDEX.has(k))
    .sort((a, b) => RECORD_PREFIX_INDEX.get(a)! - RECORD_PREFIX_INDEX.get(b)!)
  const rest = keys.filter((k) => !RECORD_PREFIX_INDEX.has(k)).sort()
  return [...prefixed, ...rest]
}

function assertNestedKeysAlphabetical(value: unknown, path: string): void {
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertNestedKeysAlphabetical(item, `${path}[${i}]`))
    return
  }
  if (typeof value === 'object' && value !== null) {
    const rec = value as Record<string, unknown>
    const keys = Object.keys(rec)
    expect(keys, `${path}: nested keys alphabetical`).toEqual([...keys].sort())
    for (const k of keys) assertNestedKeysAlphabetical(rec[k], `${path}.${k}`)
  }
}

function linesOf(text: string): string[] {
  expect(text.endsWith('\n'), 'ends with a single LF').toBe(true)
  expect(text.endsWith('\n\n'), 'no trailing blank line').toBe(false)
  expect(text.includes('\r'), 'no CR in written file').toBe(false)
  return text.slice(0, -1).split('\n')
}

function assertBoardFileShape(text: string, board: BoardState, meta: BoardFileMeta, ctx: string): void {
  const lines = linesOf(text)
  const expectedCount = 1 + board.frames.length + board.objects.length + (board.wires?.length ?? 0)
  expect(lines.length, `${ctx}: one header + one line per record`).toBe(expectedCount)

  const header = JSON.parse(lines[0]!) as Record<string, unknown>
  const expectedHeaderKeys = board.appearance
    ? ['yuriful', 'format', 'id', 'savedBy', 'title', 'appearance']
    : ['yuriful', 'format', 'id', 'savedBy', 'title']
  expect(Object.keys(header), `${ctx}: header key order`).toEqual(expectedHeaderKeys)
  expect(header.yuriful, `${ctx}: yuriful marker`).toBe('board')
  expect(header.format, `${ctx}: format`).toBe(BOARD_FILE_FORMAT)
  expect(header.id, `${ctx}: meta.id`).toBe(meta.id)
  expect(header.savedBy, `${ctx}: meta.savedBy`).toBe(meta.savedBy)
  expect(header.title, `${ctx}: title`).toBe(board.title)
  if (board.appearance) assertNestedKeysAlphabetical(header.appearance, `${ctx}.header.appearance`)

  const expectedOrder: Array<['frame' | 'object' | 'wire', string]> = [
    ...board.frames.map((f): ['frame', string] => ['frame', f.id]),
    ...board.objects.map((o): ['object', string] => ['object', o.id]),
    ...(board.wires ?? []).map((w): ['wire', string] => ['wire', w.id]),
  ]

  for (let i = 0; i < expectedOrder.length; i++) {
    const rec = JSON.parse(lines[i + 1]!) as Record<string, unknown>
    const keys = Object.keys(rec)
    expect(keys[0], `${ctx} line ${i + 1}: starts with kind`).toBe('kind')
    expect(rec.kind, `${ctx} line ${i + 1}: kind`).toBe(expectedOrder[i]![0])
    expect(rec.id, `${ctx} line ${i + 1}: id order`).toBe(expectedOrder[i]![1])
    expect(keys, `${ctx} line ${i + 1}: key order`).toEqual(expectedRecordKeys(keys))
    for (const k of keys) assertNestedKeysAlphabetical(rec[k], `${ctx} line ${i + 1}.${k}`)
  }
}

function assertRoundTrip(board: BoardState, meta: BoardFileMeta, ctx: string): string {
  const boardSnap = clone(board)
  const metaSnap = { ...meta }
  const text1 = writeBoardFile(board, meta)
  expect(typeof text1, `${ctx}: writeBoardFile returns string`).toBe('string')
  const text = text1 as string
  expect(writeBoardFile(board, meta), `${ctx}: writing twice gives identical text`).toBe(text)
  expect(board, `${ctx}: board not mutated`).toEqual(boardSnap)
  expect(meta, `${ctx}: meta not mutated`).toEqual(metaSnap)

  const read = readBoardFile(text)
  expect(read.ok, `${ctx}: readBoardFile ok`).toBe(true)
  if (read.ok) {
    expect(read.meta, `${ctx}: meta round-trip`).toEqual(meta)
    expect(read.board, `${ctx}: board matches parseDoc(serializeDoc(b)) without view`).toEqual(expectedStateOf(board))
    expect('viewport' in read.board, `${ctx}: no viewport on read board`).toBe(false)
    expect(writeBoardFile(read.board, read.meta), `${ctx}: write(read(write(b))) gives same text`).toBe(text)
  }
  return text
}

function expectFailure(res: ReadBoardFile, reason: 'unreadable' | 'newer', ctx: string): void {
  expect(res.ok, `${ctx}: ok is false`).toBe(false)
  if (!res.ok) {
    expect(res.reason, `${ctx}: reason`).toBe(reason)
    expect(res.detail.trim().length, `${ctx}: detail non-empty`).toBeGreaterThan(0)
  }
}

function buildUnstorableBoards(): Array<{ label: string; board: BoardState }> {
  const base = makeFullBoard()
  const huge = 'x'.repeat(500_001)
  const loop: Record<string, unknown> = { type: 'blockquote' }
  loop.blocks = [loop]
  const withRich = (fields: Record<string, unknown>): BoardState => ({
    ...clone(base),
    objects: [...clone(base.objects), { type: 'text', id: 'bad-rich', left: 0, top: 0, angle: 0, text: 'x', fontSize: 16, width: 200, ...fields } as ObjectRecord],
  })
  return [
    { label: 'oversized rich text (>500,000 chars)', board: withRich({ text: huge, blocks: [{ type: 'codeBlock', text: huge }] }) },
    { label: 'empty blocks array', board: withRich({ blocks: [] }) },
    { label: 'unknown block type', board: withRich({ blocks: [{ type: 'table', rows: [] }] }) },
    { label: 'cyclic blocks tree', board: withRich({ blocks: [loop] }) },
    { label: 'duplicate object ids', board: makeBoard({ objects: [makeCompactText('dup'), makeCompactText('dup', { left: 20 })] }) },
    { label: 'image with scaleX 0', board: makeBoard({ objects: [makeImage('i0', { scaleX: 0 })] }) },
    { label: 'frame with width 0', board: makeBoard({ frames: [makeFrame('f0', { width: 0 })] }) },
    { label: 'text with fontSize 0', board: makeBoard({ objects: [makeCompactText('t0', { fontSize: 0 })] }) },
  ]
}

describe('rules 7, 8, 9, 22c: board file round-trip and stability', () => {
  it('round-trips every frozen reference board with identical text on rewrite', async () => {
    const frozen = await getFrozenBoards()
    expect(frozen.length).toBeGreaterThan(500)
    for (const { label, board } of frozen) {
      const text = assertRoundTrip(board, META, `frozen:${label}`)
      assertBoardFileShape(text, board, META, `frozen:${label}`)
    }
  })

  it(`round-trips every step across ${SEED_COUNT} seeded random boards (${SEED_COUNT * STEPS_PER_SEED} boards)`, () => {
    for (const seq of getSeededSequences()) {
      const meta: BoardFileMeta = { id: `board-seed-${seq.seed}`, savedBy: seq.seed % 2 === 0 ? 'naky' : 'yoru' }
      for (let i = 0; i < seq.steps.length; i++) {
        const board = seq.steps[i]!.after
        const text = assertRoundTrip(board, meta, `seed=${seq.seed} step=${i}`)
        if (i === seq.steps.length - 1) assertBoardFileShape(text, board, meta, `seed=${seq.seed} final`)
      }
    }
  }, 20_000)
})

describe('rules 7, 22c, 22f: board file shape, ordering, and key layout', () => {
  it('writes exact header keys, section order, key prefix, alphabetical nested keys, and LF ending', () => {
    const empty = makeBoard({ title: 'Blank' })
    assertBoardFileShape(assertRoundTrip(empty, META, 'empty'), empty, META, 'empty')

    const full = makeFullBoard()
    assertBoardFileShape(assertRoundTrip(full, META, 'full'), full, META, 'full')

    const withPresets = makeBoard({ ...clone(full), appearance: APPEARANCE_WITH_PRESETS })
    assertValidBoard(withPresets, 'withPresets')
    assertBoardFileShape(assertRoundTrip(withPresets, META, 'presets'), withPresets, META, 'presets')
  })

  it('changes only one line for one changed/added/removed record, only line 1 for title or savedBy, and nothing for view', () => {
    const base = makeFullBoard()
    const baseText = writeBoardFile(base, META) as string
    const baseLines = linesOf(baseText)

    const diffLineIndexes = (a: readonly string[], b: readonly string[]): number[] =>
      a.flatMap((line, i) => (line !== b[i] ? [i] : []))

    const movedObj = clone(base)
    movedObj.objects[0]!.left += 45
    const movedLines = linesOf(writeBoardFile(movedObj, META) as string)
    expect(movedLines.length).toBe(baseLines.length)
    expect(diffLineIndexes(baseLines, movedLines)).toEqual([1 + base.frames.length])

    const renamedFrame = clone(base)
    renamedFrame.frames[1]!.name = 'Renamed Notes'
    const renamedLines = linesOf(writeBoardFile(renamedFrame, META) as string)
    expect(renamedLines.length).toBe(baseLines.length)
    expect(diffLineIndexes(baseLines, renamedLines)).toEqual([2])

    const editedText = clone(base)
    const t1Idx = editedText.objects.findIndex((o) => o.id === 't1')
    const t1 = editedText.objects[t1Idx]!
    if (t1.type === 'text') t1.text = 'Title line\nGo to notes updated'
    const editedLines = linesOf(writeBoardFile(editedText, META) as string)
    expect(editedLines.length).toBe(baseLines.length)
    expect(diffLineIndexes(baseLines, editedLines)).toEqual([1 + base.frames.length + t1Idx])

    const added = clone(base)
    added.objects.push(makeCompactText('tNew', { left: 900 }))
    const addedLines = linesOf(writeBoardFile(added, META) as string)
    expect(addedLines.length).toBe(baseLines.length + 1)
    const addPos = 1 + base.frames.length + base.objects.length
    expect([...addedLines.slice(0, addPos), ...addedLines.slice(addPos + 1)]).toEqual(baseLines)

    const removed = clone(base)
    removed.wires = removed.wires!.slice(0, 1)
    const removedLines = linesOf(writeBoardFile(removed, META) as string)
    expect(removedLines.length).toBe(baseLines.length - 1)
    expect(removedLines).toEqual(baseLines.slice(0, -1))

    const retitled = clone(base)
    retitled.title = 'Retitled Studio'
    expect(diffLineIndexes(baseLines, linesOf(writeBoardFile(retitled, META) as string))).toEqual([0])

    const otherDevice: BoardFileMeta = { ...META, savedBy: 'seoyeon' }
    expect(diffLineIndexes(baseLines, linesOf(writeBoardFile(base, otherDevice) as string))).toEqual([0])

    const docA = toBoardDoc(base, { zoom: 1, panX: 0, panY: 0 })
    const docB = toBoardDoc(base, { zoom: 3.5, panX: -840, panY: 420 })
    expect(writeBoardFile(docA, META)).toBe(baseText)
    expect(writeBoardFile(docB, META)).toBe(baseText)
  })
})

describe('rule 9: writeBoardFile refuses unstorable boards', () => {
  it('returns null without throwing for every board the loader would refuse', () => {
    for (const { label, board } of buildUnstorableBoards()) {
      expect(writeBoardFile(board, META), label).toBeNull()
    }
  })
})

describe('rules 9, 10, 22f: readBoardFile line endings, newer format, and unreadable inputs', () => {
  it('reads CRLF line endings to the same board and meta (rule 22f)', () => {
    const board = makeFullBoard()
    const lf = writeBoardFile(board, META) as string
    const crlf = lf.replace(/\n/g, '\r\n')
    const read = readBoardFile(crlf)
    expect(read.ok).toBe(true)
    if (read.ok) {
      expect(read.meta).toEqual(META)
      expect(read.board).toEqual(expectedStateOf(board))
    }
  })

  it('reports format 2 (and higher) as newer without throwing (rule 10)', () => {
    const headerV2 = `{"yuriful":"board","format":2,"id":"b1","savedBy":"naky","title":"Future"}\n`
    expectFailure(readBoardFile(headerV2), 'newer', 'format 2')
    const headerV99 = `{"yuriful":"board","format":99,"id":"b1","savedBy":"naky","title":"Far future"}\n`
    expectFailure(readBoardFile(headerV99), 'newer', 'format 99')
  })

  it('reports unreadable without throwing for malformed headers, records, __proto__, random bytes, and 5 MB input', () => {
    const validHeader = `{"yuriful":"board","format":1,"id":"b1","savedBy":"naky","title":"Ok"}`
    const rng = createRng(909)
    const randomBytes = Array.from({ length: 512 }, () => String.fromCharCode(rng.int(0, 255))).join('')

    const cases: Array<[string, string]> = [
      ['empty text', ''],
      ['first line not JSON', 'not valid json\n'],
      ['first line missing yuriful key', `{"format":1,"id":"b1","savedBy":"naky","title":"No marker"}\n`],
      ['first line wrong yuriful value', `{"yuriful":"not-a-board","format":1,"id":"b1","savedBy":"naky","title":"Wrong marker"}\n`],
      ['later line not JSON', `${validHeader}\n{broken json\n`],
      ['later line unknown kind', `${validHeader}\n{"kind":"note","id":"n1","text":"hi"}\n`],
      ['record parseDoc refuses (image without assetId)', `${validHeader}\n{"kind":"object","id":"i1","type":"image","left":0,"top":0,"angle":0,"scaleX":1,"scaleY":1}\n`],
      ['record parseDoc refuses (frame with width 0)', `${validHeader}\n{"kind":"frame","id":"f1","name":"Bad","left":0,"top":0,"width":0,"height":100}\n`],
      ['header line with __proto__ key', `{"yuriful":"board","format":1,"id":"b1","savedBy":"naky","title":"Ok","__proto__":{"polluted":true}}\n`],
      ['record line with __proto__ key', `${validHeader}\n{"kind":"frame","id":"f1","name":"F","left":0,"top":0,"width":100,"height":100,"__proto__":{"polluted":true}}\n`],
      ['random bytes', randomBytes],
      ['5 MB string of one character', 'a'.repeat(5 * 1024 * 1024)],
    ]

    for (const [label, input] of cases) {
      expectFailure(readBoardFile(input), 'unreadable', label)
    }
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined()
  })

  it('survives 200 seeded corruptions of a valid file without throwing, returning only rewritable boards or ok:false', () => {
    const baseText = writeBoardFile(makeFullBoard(), META) as string
    const baseLines = linesOf(baseText)
    const rng = createRng(2026)

    for (let seed = 0; seed < 200; seed++) {
      const mode = seed % 5
      let corrupted: string
      if (mode === 0) {
        // Delete a line
        const idx = rng.int(0, baseLines.length - 1)
        const next = baseLines.filter((_, i) => i !== idx)
        corrupted = next.length > 0 ? `${next.join('\n')}\n` : ''
      } else if (mode === 1) {
        // Duplicate a line
        const idx = rng.int(0, baseLines.length - 1)
        const next = [...baseLines]
        next.splice(idx, 0, baseLines[idx]!)
        corrupted = `${next.join('\n')}\n`
      } else if (mode === 2) {
        // Swap two lines of different kinds
        const kinds = baseLines.map((l, i) => (i === 0 ? 'header' : (JSON.parse(l) as { kind: string }).kind))
        const a = rng.int(0, baseLines.length - 1)
        const others = kinds.flatMap((k, i) => (k !== kinds[a] ? [i] : []))
        const b = rng.pick(others)
        const next = [...baseLines]
        ;[next[a], next[b]] = [next[b]!, next[a]!]
        corrupted = `${next.join('\n')}\n`
      } else if (mode === 3) {
        // Cut text at a random character
        const cut = rng.int(0, baseText.length - 1)
        corrupted = baseText.slice(0, cut)
      } else {
        // Flip one character
        const pos = rng.int(0, baseText.length - 1)
        const flipped = String.fromCharCode((baseText.charCodeAt(pos) ^ 0x1f) & 0x7f)
        corrupted = `${baseText.slice(0, pos)}${flipped}${baseText.slice(pos + 1)}`
      }

      const res = readBoardFile(corrupted)
      if (res.ok) {
        expect(typeof writeBoardFile(res.board, res.meta), `corruption seed=${seed} mode=${mode}: rewritable`).toBe('string')
      } else {
        expect(['unreadable', 'newer'], `corruption seed=${seed} mode=${mode}: reason`).toContain(res.reason)
        expect(res.detail.trim().length, `corruption seed=${seed} mode=${mode}: detail`).toBeGreaterThan(0)
      }
    }
  })
})
