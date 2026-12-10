import { describe, expect, it } from 'vitest'
import { BOARD_FILE_FORMAT, readBoardFile, writeBoardFile } from './boardFile.ts'
import type { BoardFileMeta } from './boardFile.ts'
import { DEFAULT_VIEWPORT, parseDoc, serializeDoc } from './doc.ts'
import type { BoardState } from './ops.ts'
import {
  APPEARANCE_WITH_PRESETS, clone, generateSequence, loadFrozenReferencePairs, makeBlocksText, makeBoard, makeCaption,
  makeCompactText, makeFrame, makeFullBoard, makeImage, makeWire, toBoardDoc,
} from './opsRules.testkit.ts'
import type { FrozenPair } from './opsRules.testkit.ts'

const META: BoardFileMeta = { id: 'board-1', savedBy: 'naky' }

/** The board `parseDoc(serializeDoc(b))` gives, without the view: what reading a written file must give. */
function expected(board: BoardState): BoardState {
  const doc = parseDoc(serializeDoc(toBoardDoc(board)))
  if (!doc) throw new Error('not a loadable board')
  return { frames: doc.frames, objects: doc.objects, ...(doc.wires && { wires: doc.wires }), title: doc.title, ...(doc.appearance && { appearance: doc.appearance }) }
}

function expectRoundTrip(board: BoardState, label: string): string {
  const text = writeBoardFile(board, META)
  expect(text, `${label}: written`).not.toBeNull()
  const read = readBoardFile(text as string)
  expect(read.ok, `${label}: read`).toBe(true)
  if (!read.ok) return ''
  expect(read.meta, label).toEqual(META)
  expect(read.board, label).toEqual(expected(board))
  expect(writeBoardFile(board, META), `${label}: written twice`).toBe(text)
  expect(writeBoardFile(read.board, META), `${label}: written again from what was read`).toBe(text)
  return text as string
}

const seeds = Array.from({ length: 200 }, (_, s) => generateSequence(s + 1, 25))
let frozen: Promise<FrozenPair[]> | undefined
const frozenPairs = () => (frozen ??= loadFrozenReferencePairs())

const diffLines = (a: string, b: string): number => {
  const x = a.split('\n')
  const y = b.split('\n')
  if (x.length !== y.length) return Infinity
  return x.filter((l, i) => l !== y[i]).length
}

describe('writing and reading a board file (rules 7 to 9)', () => {
  it('round-trips every board of 200 seeded sequences', () => {
    for (const seq of seeds) for (const [i, step] of seq.steps.entries()) expectRoundTrip(step.after, `seed=${seq.seed} step=${i}`)
  })

  it('round-trips every board in the frozen references', async () => {
    const pairs = await frozenPairs()
    expect(pairs.length).toBeGreaterThan(0)
    for (const p of pairs) {
      expectRoundTrip(p.a, `${p.label} a`)
      expectRoundTrip(p.b, `${p.label} b`)
    }
  })

  it('writes the first line, one line per record in stacking order, the fixed key order and a final line feed', () => {
    const board = makeBoard({
      title: 'Moodboard',
      frames: [makeFrame('f1', { name: 'Hero', locked: true })],
      objects: [
        makeImage('i1', { frameId: 'f1', crop: { y: 2, x: 1, width: 30, height: 20 } }),
        makeCaption('c1', 'i1', { captionSide: 'top' }),
      ],
      wires: [],
    })
    expect(writeBoardFile(board, META)).toBe(
      [
        '{"yuriful":"board","format":1,"id":"board-1","savedBy":"naky","title":"Moodboard"}',
        '{"kind":"frame","id":"f1","name":"Hero","left":40,"top":40,"width":420,"height":320,"locked":true}',
        '{"kind":"object","id":"i1","type":"image","frameId":"f1","assetId":"asset-i1","left":80,"top":80,"angle":0,"scaleX":1,"scaleY":1,"crop":{"height":20,"width":30,"x":1,"y":2}}',
        '{"kind":"object","id":"c1","type":"text","captionOf":"i1","left":80,"top":260,"width":180,"angle":0,"captionSide":"top","fontSize":14,"text":"Caption c1"}',
        '',
      ].join('\n'),
    )
  })

  it('puts the appearance after the title, keys alphabetical inside it, and writes wires last', () => {
    const board = makeBoard({ frames: [makeFrame('f1'), makeFrame('f2')], wires: [makeWire('w1', 'f1', 'f2', { arrow: true })], appearance: APPEARANCE_WITH_PRESETS })
    const lines = (writeBoardFile(board, META) as string).split('\n')
    expect(lines[0]).toBe(
      '{"yuriful":"board","format":1,"id":"board-1","savedBy":"naky","title":"Untitled board","appearance":{"presets":[{"name":"Studio","style":{"background":"#efe8dc","pattern":"grid","patternColor":"#cfc3ae"}}],"style":{"background":"#f3e9d6","pattern":"none","patternColor":"#cdbda0"}}}',
    )
    expect(lines[3]).toBe('{"kind":"wire","id":"w1","arrow":true,"fromEdge":"right","fromFrameId":"f1","toEdge":"left","toFrameId":"f2"}')
  })

  it('never writes the view', () => {
    const doc = { ...toBoardDoc(makeFullBoard()), viewport: { zoom: 2, panX: 300, panY: -40 } }
    const text = writeBoardFile(doc, META) as string
    expect(text).not.toContain('viewport')
    expect(text).not.toContain('zoom')
    expect(writeBoardFile(makeFullBoard(), META)).toBe(text)
  })

  it('changes exactly one line when one record changes', () => {
    let checked = 0
    for (const seq of seeds) {
      const board = seq.steps[seq.steps.length - 1]!.after
      const text = writeBoardFile(board, META) as string
      for (const stack of ['frames', 'objects', 'wires'] as const) {
        const list = board[stack] ?? []
        if (list.length === 0) continue
        const moved = clone(board)
        const rec = moved[stack]![Math.floor(list.length / 2)]!
        if ('left' in rec) rec.left += 7
        else rec.arrow = rec.arrow ? undefined : true
        if (!('left' in rec) && rec.arrow === undefined) delete rec.arrow
        expect(diffLines(text, writeBoardFile(moved, META) as string), `seed=${seq.seed} ${stack}`).toBe(1)
        checked++
      }
    }
    expect(checked).toBeGreaterThan(300)
  })

  it('is UTF-8 safe text: emoji, CJK and line breaks stay on their line', () => {
    const board = makeBoard({ title: 'ジャケット 😀', objects: [makeCompactText('t1', { text: 'a\nb \u2028 😀\u0301 漢字' }), makeBlocksText('b1')] })
    const text = expectRoundTrip(board, 'unicode')
    expect(text.split('\n')).toHaveLength(4)
  })

  it('returns null for a board the loader would refuse, and for a meta it could not read back', () => {
    expect(writeBoardFile(makeBoard({ objects: [makeImage('i1', { scaleX: 0 })] }), META)).toBeNull()
    expect(writeBoardFile(makeBoard({ objects: [makeCompactText('t1', { fontSize: 0 })] }), META)).toBeNull()
    expect(writeBoardFile(makeBoard({ objects: [makeImage('x'), makeCompactText('x')] }), META)).toBeNull()
    expect(writeBoardFile(makeBoard({ frames: [makeFrame('f1', { width: Number.NaN })] }), META)).toBeNull()
    expect(writeBoardFile(makeBoard(), { id: '', savedBy: 'naky' })).toBeNull()
    expect(writeBoardFile(makeBoard(), { id: 'b', savedBy: 3 as unknown as string })).toBeNull()
  })

  it('writes the board as a load reads it, so writing what was read gives the same text', () => {
    // A caption of an image the board does not have: a load drops the caption fields.
    const board = makeBoard({ objects: [makeCaption('c1', 'gone')] })
    const text = expectRoundTrip(board, 'dangling caption')
    expect(text).not.toContain('captionOf')
  })
})

describe('reading a board file', () => {
  const good = writeBoardFile(makeFullBoard(), META) as string
  const reason = (text: string) => {
    const r = readBoardFile(text)
    return r.ok ? 'ok' : r.reason
  }

  it('accepts \\r\\n line endings, a file without its last line feed, and a byte order mark', () => {
    for (const text of [good.replace(/\n/g, '\r\n'), good.slice(0, -1), `\uFEFF${good}`]) {
      const r = readBoardFile(text)
      expect(r.ok).toBe(true)
      if (r.ok) expect(r.board).toEqual(expected(makeFullBoard()))
    }
  })

  it('reads a file without the device that saved it as naming none', () => {
    const r = readBoardFile('{"yuriful":"board","format":1,"id":"b"}\n')
    expect(r).toEqual({ ok: true, board: { frames: [], objects: [], title: 'Untitled board' }, meta: { id: 'b', savedBy: '' } })
  })

  it('gives "newer" for a format above this build, whatever follows', () => {
    expect(BOARD_FILE_FORMAT).toBe(1)
    const r = readBoardFile('{"yuriful":"board","format":2,"id":"b","savedBy":"yoru"}\nthis is not JSON\n')
    expect(r).toMatchObject({ ok: false, reason: 'newer' })
    if (!r.ok) expect(r.detail).toMatch(/newer/)
  })

  it.each([
    ['nothing', ''],
    ['only line feeds', '\n\n'],
    ['a first line that is not JSON', 'hello\n'],
    ['a first line that is not a board line', '{"kind":"frame","id":"f1"}\n'],
    ['a first line of another program', '{"yuriful":"note","format":1,"id":"b"}\n'],
    ['a first line that is a list', '[1]\n'],
    ['format 0', '{"yuriful":"board","format":0,"id":"b"}\n'],
    ['format as text', '{"yuriful":"board","format":"1","id":"b"}\n'],
    ['no format', '{"yuriful":"board","id":"b"}\n'],
    ['no id', '{"yuriful":"board","format":1,"savedBy":"naky"}\n'],
    ['an empty id', '{"yuriful":"board","format":1,"id":""}\n'],
    ['a device that is not text', '{"yuriful":"board","format":1,"id":"b","savedBy":7}\n'],
    ['a line that is not JSON', `${good}nope\n`],
    ['an empty line in the middle', good.replace('\n', '\n\n')],
    ['a line that is a list', `${good}[]\n`],
    ['an unknown kind', `${good}{"kind":"note","id":"n1"}\n`],
    ['a line without a kind', `${good}{"id":"n1"}\n`],
    ['a record the loader refuses', `${good}{"kind":"object","id":"x1","type":"image","assetId":"a","left":0,"top":0,"angle":0,"scaleX":0,"scaleY":1}\n`],
    ['an id used twice', `${good}{"kind":"frame","id":"f1","name":"Again","left":0,"top":0,"width":10,"height":10}\n`],
    ['__proto__ on the first line', '{"yuriful":"board","format":1,"id":"b","__proto__":{"x":1}}\n'],
    ['__proto__ in a record', `${good}{"kind":"frame","__proto__":{},"id":"f9","name":"A","left":0,"top":0,"width":10,"height":10}\n`],
    ['constructor in a record', `${good}{"kind":"frame","constructor":1,"id":"f9","name":"A","left":0,"top":0,"width":10,"height":10}\n`],
    ['prototype nested in a record', `${good}{"kind":"object","id":"t9","type":"text","left":0,"top":0,"angle":0,"text":"x","fontSize":10,"width":10,"spans":[{"start":0,"end":1,"prototype":true}]}\n`],
  ])('gives "unreadable" with a reason for %s', (_, text) => {
    const r = readBoardFile(text)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.reason).toBe('unreadable')
      expect(r.detail.length).toBeGreaterThan(0)
    }
  })

  it('names the line the loader refuses', () => {
    const r = readBoardFile(`${good}{"kind":"object","id":"x1","type":"image","assetId":"a","left":0,"top":0,"angle":0,"scaleX":0,"scaleY":1}\n`)
    if (r.ok) throw new Error('read')
    expect(r.detail).toContain(`line ${good.split('\n').length}`)
  })

  it('never throws, whatever text it is given', () => {
    let s = 7
    const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 2 ** 32)
    const pieces = ['{', '}', '[', ']', '"', ':', ',', '\n', '\r', 'kind', 'yuriful', 'board', 'format', '1', '2', 'null', '\\', '\uD83D', '😀']
    for (let n = 0; n < 2000; n++) {
      let text = ''
      if (n % 2 === 0) {
        const at = Math.floor(rnd() * good.length)
        text = good.slice(0, at) + pieces[Math.floor(rnd() * pieces.length)] + good.slice(at + Math.floor(rnd() * 4))
      } else for (let k = Math.floor(rnd() * 40); k > 0; k--) text += pieces[Math.floor(rnd() * pieces.length)]
      expect(() => readBoardFile(text)).not.toThrow()
    }
    const deep = `{"yuriful":"board","format":1,"id":"b"}\n{"kind":"object","x":${'['.repeat(200_000)}${']'.repeat(200_000)}}\n`
    expect(reason(deep)).toBe('unreadable')
    for (const junk of [null, undefined, 5, {}, []]) expect(reason(junk as unknown as string)).toBe('unreadable')
  })

  it('reads a board whose stored view is in the first line as having none', () => {
    const r = readBoardFile('{"yuriful":"board","format":1,"id":"b","savedBy":"x","title":"T","viewport":{"zoom":3,"panX":1,"panY":2}}\n')
    expect(r.ok && r.board).toEqual({ frames: [], objects: [], title: 'T' })
    expect(DEFAULT_VIEWPORT.zoom).toBe(1)
  })
})
