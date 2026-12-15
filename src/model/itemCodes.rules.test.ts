/**
 * Rule tests for step 6a: short label codes (docs/agent-canvas-slice-6-plan.md, rules L1 to L4;
 * spec rule 32 and V2). Written before the implementation.
 */
import { describe, expect, it } from 'vitest'
import { readBoardFile, writeBoardFile } from './boardFile.ts'
import { parseDoc, serializeDoc } from './doc.ts'
import { CODE_ALPHABET, generateItemCode, isValidItemCode, stampItemCodes, stripItemCodes, withItemCodes } from './itemCodes.ts'
import { applyOpsChecked, diffBoards } from './ops.ts'
import type { BoardState } from './ops.ts'
import { compactOps, expandOps } from './opsCompact.ts'
import { boardToMarkdown } from './reading/boardToMarkdown.ts'
import { findIn, hitsToMarkdown } from './reading/find.ts'
import { asGivenOrder, makeCaption, makeDoc, makeFrame, makeImage, makeText } from './reading/reading.testkit.ts'
import { outlineOf, partOf } from './reading/readingViews.ts'
import { withSizes } from './sizes.ts'
import type { BoardDoc, FrameRecord, ObjectRecord } from './types.ts'

const LOOK_ALIKES = ['0', 'O', '1', 'I', 'L', '2', 'Z', '5', 'S', '8', 'B']

/** A seeded generator in [0, 1). */
function rng(seed: number): () => number {
  let a = seed >>> 0 || 1
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type Rec = FrameRecord | ObjectRecord
const recordsOf = (doc: Pick<BoardDoc, 'frames' | 'objects'>): Rec[] => [...doc.frames, ...doc.objects]
const codesOf = (doc: Pick<BoardDoc, 'frames' | 'objects'>): Map<string, string | undefined> => new Map(recordsOf(doc).map((r) => [r.id, r.code]))

function expectCodesValidAndUnique(doc: BoardDoc, context: string) {
  const seen = new Set<string>()
  for (const r of recordsOf(doc)) {
    if (r.code === undefined) continue
    expect(isValidItemCode(r.code), `${context}: ${r.id} has a valid code (${r.code})`).toBe(true)
    expect(seen.has(r.code), `${context}: ${r.code} is used once`).toBe(false)
    seen.add(r.code)
  }
}

const board = (objects: ObjectRecord[], frames: FrameRecord[] = [], patch: Partial<BoardDoc> = {}): BoardDoc => makeDoc({ title: 'Codes', frames, objects, ...patch })
const READ = { file: 'Codes.board.jsonl', imageFiles: new Map<string, string | null>([['asset-i1', 'cover.png']]), order: asGivenOrder }
const stateOf = (doc: BoardDoc): BoardState => ({ title: doc.title, frames: doc.frames, objects: doc.objects, ...(doc.wires && { wires: doc.wires }) })

// ---- L1: alphabet and length ----------------------------------------------------------------

describe('L1: the alphabet and the length of a code', () => {
  it('L1: the alphabet is the 25 characters with no look-alikes', () => {
    expect(CODE_ALPHABET).toBe('ACDEFGHJKMNPQRTUVWXY34679')
    expect(new Set(CODE_ALPHABET).size).toBe(25)
    for (const c of LOOK_ALIKES) expect(CODE_ALPHABET.includes(c), c).toBe(false)
  })

  it('L1: a valid code is two or three characters of the alphabet, upper case', () => {
    for (const good of ['K4', 'AA', '99', 'K4X', 'YYY']) expect(isValidItemCode(good), good).toBe(true)
    for (const bad of ['', 'K', 'k4', 'K4XY', 'B2', 'K0', 'O1', ' K4', 'K4 ', 'K-4', 4, null, undefined, {}, ['K4']]) {
      expect(isValidItemCode(bad), String(bad)).toBe(false)
    }
  })

  it('L1: two characters while fewer than 600 codes are in use, three from 600 on; never one already in use', () => {
    const random = rng(1)
    const used = new Set<string>()
    for (let i = 0; i < 700; i++) {
      const code = generateItemCode(used, random)
      expect(code).not.toBeNull()
      expect(isValidItemCode(code), code ?? '').toBe(true)
      expect(code!.length, `code ${i}`).toBe(used.size < 600 ? 2 : 3)
      expect(used.has(code!)).toBe(false)
      used.add(code!)
    }
  })

  it('L1: with 599 two-character codes in use, the next one still fits in two characters (26 are free)', () => {
    const used = new Set<string>()
    for (const a of CODE_ALPHABET) for (const b of CODE_ALPHABET) if (used.size < 599) used.add(a + b)
    for (const seed of [1, 2, 3, 4, 5]) {
      const code = generateItemCode(used, rng(seed))!
      expect(code.length).toBe(2)
      expect(used.has(code)).toBe(false)
    }
  })

  it('L1: a generator that always answers the same number still finds a free code', () => {
    const used = new Set<string>()
    for (let i = 0; i < 50; i++) used.add(generateItemCode(used, () => 0)!)
    expect(used.size).toBe(50)
  })
})

// ---- L2: stored and read back ---------------------------------------------------------------

describe('L2: a code is stored with its item and read back', () => {
  const coded = board(
    [makeImage('i1', { code: 'K4', frameId: 'f1' }), makeCaption('c1', 'i1', 'Under it', { code: 'C7' }), makeText('t1', 'Loose', { code: 'X9Y' })],
    [makeFrame('f1', { name: 'Sleeves', code: 'F3' })],
  )

  it('L2: frames, images, texts and captions keep their codes through serializeDoc and parseDoc', () => {
    const back = parseDoc(serializeDoc(coded))!
    expect(codesOf(back)).toEqual(new Map([['f1', 'F3'], ['i1', 'K4'], ['c1', 'C7'], ['t1', 'X9Y']]))
  })

  it('L2: the board file writes `code` right after `id`, and reads it back', () => {
    const text = writeBoardFile(stateOf(coded), { id: 'b1', savedBy: 'naky' })!
    const lines = text.trim().split('\n').slice(1)
    for (const line of lines) expect(line.startsWith('{"kind":'), line).toBe(true)
    expect(lines[0]).toMatch(/^\{"kind":"frame","id":"f1","code":"F3","name":/)
    expect(lines[1]).toMatch(/^\{"kind":"object","id":"i1","code":"K4","type":"image",/)
    const read = readBoardFile(text)
    expect(read.ok && codesOf(read.board)).toEqual(codesOf(coded))
  })

  it('L2: a board without codes is written exactly as before (no code key)', () => {
    const plain = board([makeText('t1', 'Loose')], [makeFrame('f1')])
    expect(writeBoardFile(stateOf(plain), { id: 'b1', savedBy: 'naky' })).not.toContain('"code"')
    expect(JSON.stringify(serializeDoc(plain))).not.toContain('"code"')
  })

  it('L2: an invalid code is dropped silently and never refuses the board', () => {
    for (const bad of ['k4', 'B2', 'K', 'ABCD', 7, null, true, { x: 1 }, '']) {
      const raw = serializeDoc(board([makeText('t1', 'x')], [makeFrame('f1')])) as unknown as { frames: Array<Record<string, unknown>>; objects: Array<Record<string, unknown>> }
      raw.frames[0]!.code = bad
      raw.objects[0]!.code = bad
      const back = parseDoc(raw)
      expect(back, String(bad)).not.toBeNull()
      expect(back!.frames[0]).not.toHaveProperty('code')
      expect(back!.objects[0]).not.toHaveProperty('code')
    }
  })

  it('L2: two records sharing a code on load: the first keeps it, the later one loses it (frames before objects)', () => {
    const raw = serializeDoc(board(
      [makeText('t1', 'a', { code: 'K4' }), makeText('t2', 'b', { code: 'K4' }), makeText('t3', 'c', { code: 'M7' })],
      [makeFrame('f1', { code: 'M7' })],
    ))
    const back = parseDoc(raw)!
    expect(codesOf(back)).toEqual(new Map([['f1', 'M7'], ['t1', 'K4'], ['t2', undefined], ['t3', undefined]]))
  })

  it('L2: operations carry a code: a diff that adds or changes one applies, round-trips through the compact form and reads back', () => {
    const before = board([makeText('t1', 'a')])
    const after = board([makeText('t1', 'a', { code: 'K4' }), makeText('t2', 'b', { code: 'M7' })])
    const ops = diffBoards(stateOf(before), stateOf(after))
    const applied = applyOpsChecked(stateOf(before), expandOps(compactOps(ops), stateOf(before)))
    expect(applied.ok).toBe(true)
    expect(applied.ok && codesOf(applied.board)).toEqual(new Map([['t1', 'K4'], ['t2', 'M7']]))
  })

  it('L2: an operation that would give two records one code, or an invalid code, is refused (it would not read back)', () => {
    const before = board([makeText('t1', 'a', { code: 'K4' }), makeText('t2', 'b')])
    const dup = applyOpsChecked(stateOf(before), [{ op: 'set', stack: 'object', id: 't2', set: { code: 'K4' }, was: { unset: ['code'] } }])
    expect(dup.ok).toBe(false)
    const bad = applyOpsChecked(stateOf(before), [{ op: 'set', stack: 'object', id: 't2', set: { code: 'b2' }, was: { unset: ['code'] } }])
    expect(bad.ok).toBe(false)
  })
})

// ---- L3: assignment at save time ------------------------------------------------------------

describe('L3: codes are given when a save carries a change', () => {
  const plain = board([makeImage('i1', { frameId: 'f1' }), makeCaption('c1', 'i1', 'cap'), makeText('t1', 'note')], [makeFrame('f1')])

  it('L3: opening a board without codes and saving only a new view adds nothing: the very same board', () => {
    const moved = { ...plain, viewport: { zoom: 2, panX: 40, panY: -10 } }
    expect(withItemCodes(plain, moved, rng(1))).toBe(moved)
  })

  it('L3: a save whose only difference is sizes is quiet too', () => {
    const sized = withSizes(plain, { ...plain, title: 'x' }, { textHeight: () => 40, imageSize: () => ({ width: 10, height: 10 }) })
    const quietNext = { ...sized, title: plain.title }
    expect(withItemCodes(plain, quietNext, rng(1))).toBe(quietNext)
  })

  it('L3: the first save of a new board (nothing saved yet) gives every frame and item a code', () => {
    const out = withItemCodes(null, plain, rng(2))
    for (const r of recordsOf(out)) expect(isValidItemCode(r.code), r.id).toBe(true)
    expectCodesValidAndUnique(out, 'first save')
  })

  for (const [change, edit] of [
    ['a title', (d: BoardDoc): BoardDoc => ({ ...d, title: 'Renamed' })],
    ['a moved item', (d: BoardDoc): BoardDoc => ({ ...d, objects: d.objects.map((o) => (o.id === 't1' ? { ...o, left: 99 } : o)) })],
    ['a renamed frame', (d: BoardDoc): BoardDoc => ({ ...d, frames: d.frames.map((f) => ({ ...f, name: 'New' })) })],
    ['an added item', (d: BoardDoc): BoardDoc => ({ ...d, objects: [...d.objects, makeText('t2', 'new')] })],
    ['a removed item', (d: BoardDoc): BoardDoc => ({ ...d, objects: d.objects.filter((o) => o.id !== 't1') })],
    ['the appearance', (d: BoardDoc): BoardDoc => ({ ...d, appearance: { style: { background: 'paper' } } as BoardDoc['appearance'] })],
  ] as const) {
    it(`L3: a save carrying ${change} gives every frame and item without a code one`, () => {
      const next = edit(plain)
      const out = withItemCodes(plain, next, rng(3))
      for (const r of recordsOf(out)) expect(isValidItemCode(r.code), `${change}: ${r.id}`).toBe(true)
      expectCodesValidAndUnique(out, change)
    })
  }

  it('L3: an item keeps its code across moves, edits, renames, a lost code in the editor, and reloads', () => {
    let saved = withItemCodes(null, plain, rng(4))
    const first = codesOf(saved)
    const edits: Array<(d: BoardDoc) => BoardDoc> = [
      (d) => ({ ...d, objects: d.objects.map((o) => ({ ...o, left: o.left + 10 })) }),
      (d) => ({ ...d, frames: d.frames.map((f) => ({ ...f, name: 'Renamed', width: 999 })) }),
      (d) => ({ ...d, objects: d.objects.map((o) => (o.type === 'text' ? { ...o, text: `${o.text}!` } : o)) }),
      (d) => stripItemCodes({ ...d, title: 'editor without codes' }), // falls back to the saved code by id
      (d) => parseDoc(serializeDoc({ ...d, title: 'reloaded' }))!,
    ]
    for (const edit of edits) {
      saved = withItemCodes(saved, edit(saved), rng(5))
      expect(codesOf(saved)).toEqual(first)
    }
  })

  it('L3: a quiet save of a board whose editor lost its codes keeps the saved ones (never drops them)', () => {
    const saved = withItemCodes(null, plain, rng(6))
    const out = withItemCodes(saved, { ...stripItemCodes(saved), viewport: { zoom: 3, panX: 0, panY: 0 } }, rng(6))
    expect(codesOf(out)).toEqual(codesOf(saved))
  })

  it('L3: a copy carrying its original’s code gets a fresh one; the original keeps its own', () => {
    const saved = withItemCodes(null, plain, rng(7))
    const original = saved.objects.find((o) => o.id === 't1')!
    const next = { ...saved, objects: [...saved.objects, { ...original, id: 't1-copy' }] }
    const out = withItemCodes(saved, next, rng(7))
    expect(out.objects.find((o) => o.id === 't1')!.code).toBe(original.code)
    expect(out.objects.find((o) => o.id === 't1-copy')!.code).not.toBe(original.code)
    expectCodesValidAndUnique(out, 'copy')
  })

  it('L3: the record that held a code when last saved keeps it, even when a later record in front claims it', () => {
    const saved = board([makeText('t1', 'a', { code: 'K4' })])
    const next = board([makeText('t0', 'new', { code: 'K4' }), makeText('t1', 'a', { code: 'K4' })])
    const out = withItemCodes(saved, next, rng(8))
    expect(out.objects.find((o) => o.id === 't1')!.code).toBe('K4')
    expect(out.objects.find((o) => o.id === 't0')!.code).not.toBe('K4')
  })

  it('L3: an invalid code in the editor is replaced, not saved', () => {
    const next = board([makeText('t1', 'a', { code: 'b2' })])
    const out = withItemCodes(null, next, rng(9))
    expect(isValidItemCode(out.objects[0]!.code)).toBe(true)
  })

  it('L3: stripItemCodes takes every code off frames and items; stampItemCodes puts codes back by id', () => {
    const saved = withItemCodes(null, plain, rng(10))
    const stripped = stripItemCodes(saved)
    for (const r of recordsOf(stripped)) expect(r).not.toHaveProperty('code')
    const book = new Map([...codesOf(saved)].flatMap(([id, c]) => (c ? [[id, c] as const] : [])))
    expect(codesOf(stampItemCodes(stripped, book))).toEqual(codesOf(saved))
    expect(stampItemCodes(saved, book)).toBe(saved) // nothing to change: the same board
  })

  it('L3: more than 600 items: the first 600 codes are two characters, the rest three', () => {
    const many = board(Array.from({ length: 700 }, (_, i) => makeText(`t${i}`, `n${i}`)))
    const out = withItemCodes(null, many, rng(11))
    expectCodesValidAndUnique(out, '700 items')
    const lengths = out.objects.map((o) => o.code!.length)
    expect(lengths.filter((n) => n === 2)).toHaveLength(600)
    expect(lengths.filter((n) => n === 3)).toHaveLength(100)
    // Adding one more keeps every code and gives the new item three characters (600 or more in use).
    const more = withItemCodes(out, { ...out, objects: [...out.objects, makeText('t700', 'more')] }, rng(12))
    expect(more.objects.slice(0, 700).map((o) => o.code)).toEqual(out.objects.map((o) => o.code))
    expect(more.objects[700]!.code!.length).toBe(3)
  })

  it('L3: never changes its arguments', () => {
    const saved = withItemCodes(null, plain, rng(13))
    const next = { ...stripItemCodes(saved), title: 'changed' }
    const s = structuredClone(saved)
    const n = structuredClone(next)
    withItemCodes(saved, next, rng(13))
    expect(saved).toEqual(s)
    expect(next).toEqual(n)
  })
})

// ---- L3 property: 200 seeds over edits, copies, saves and reloads ---------------------------

describe('L3: 200 seeded runs of edits, copies, undo of a delete, saves and reloads', () => {
  it('L3: codes are always valid and unique, never change on a kept item, and every item has one after a save with a change', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const r = rng(seed)
      const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
      let n = 0
      const fresh = (prefix: string) => `${prefix}${seed}-${n++}`
      // The editor's board never holds codes itself; the session keeps a book of them (as the Editor does).
      let editor: BoardDoc = board(
        Array.from({ length: 1 + Math.floor(r() * 6) }, () => makeText(fresh('t'), 'x')),
        Array.from({ length: Math.floor(r() * 3) }, () => makeFrame(fresh('f'))),
      )
      const book = new Map<string, string>()
      const deleted: ObjectRecord[] = []
      let saved: BoardDoc | null = null
      for (let step = 0; step < 25; step++) {
        const action = pick(['add', 'remove', 'move', 'rename', 'copy', 'undo-delete', 'view', 'save', 'reload', 'bulk'] as const)
        if (action === 'add') editor = { ...editor, objects: [...editor.objects, pick([makeText(fresh('t'), 'new'), makeImage(fresh('i'))])] }
        else if (action === 'remove' && editor.objects.length > 0) {
          const gone = pick(editor.objects)
          deleted.push(gone)
          editor = { ...editor, objects: editor.objects.filter((o) => o !== gone) }
        } else if (action === 'move' && editor.objects.length > 0) {
          const moved = pick(editor.objects)
          editor = { ...editor, objects: editor.objects.map((o) => (o === moved ? { ...o, left: o.left + 5 } : o)) }
        } else if (action === 'rename' && editor.frames.length > 0) {
          editor = { ...editor, frames: editor.frames.map((f) => ({ ...f, name: `${f.name}+` })) }
        } else if (action === 'copy' && editor.objects.length > 0) {
          // Duplicate and paste: a new id, the code (if the copy were made from a saved record) stripped.
          const src = pick(saved && saved.objects.length > 0 ? saved.objects : editor.objects)
          const { code: _dropped, ...copy } = { ...src, id: fresh('copy') }
          void _dropped
          editor = { ...editor, objects: [...editor.objects, copy as ObjectRecord] }
        } else if (action === 'undo-delete' && deleted.length > 0) {
          const back = deleted.pop()!
          if (!editor.objects.some((o) => o.id === back.id)) editor = { ...editor, objects: [...editor.objects, back] }
        } else if (action === 'bulk') {
          editor = { ...editor, objects: [...editor.objects, ...Array.from({ length: 20 + Math.floor(r() * 40) }, () => makeText(fresh('b'), 'bulk'))] }
        } else if (action === 'view') editor = { ...editor, viewport: { zoom: 1 + r(), panX: r() * 100, panY: 0 } }

        if (action === 'save' || action === 'reload' || action === 'view') {
          const next = stampItemCodes(editor, book)
          const out = withItemCodes(saved, next, r)
          const ctx = `seed ${seed} step ${step} (${action})`
          expectCodesValidAndUnique(out, ctx)
          const quiet = saved !== null && action === 'view' && withItemCodes(saved, next, r) === next
          if (saved && !quiet) {
            // Anything with a change: every record has a code.
            for (const rec of recordsOf(out)) expect(isValidItemCode(rec.code), `${ctx}: ${rec.id}`).toBe(true)
          }
          if (saved) {
            const before = codesOf(saved)
            for (const rec of recordsOf(out)) {
              const had = before.get(rec.id)
              if (had !== undefined) expect(rec.code, `${ctx}: ${rec.id} keeps ${had}`).toBe(had)
            }
          }
          // A code the book remembers for an item (undo of a delete) comes back with it.
          for (const rec of recordsOf(out)) {
            const remembered = book.get(rec.id)
            if (remembered !== undefined && !recordsOf(out).some((o) => o.id !== rec.id && o.code === remembered)) expect(rec.code, `${ctx}: ${rec.id}`).toBe(remembered)
          }
          for (const rec of recordsOf(out)) if (rec.code) book.set(rec.id, rec.code)
          saved = out
          if (action === 'reload') {
            const back = parseDoc(serializeDoc(out))!
            expect(codesOf(back), `${ctx}: reload`).toEqual(codesOf(out))
            const file = readBoardFile(writeBoardFile(stateOf(out), { id: 'b', savedBy: 'd' })!)
            expect(file.ok && codesOf(file.board), `${ctx}: board file`).toEqual(codesOf(out))
            saved = back
            editor = stripItemCodes(back)
            book.clear()
            for (const rec of recordsOf(back)) if (rec.code) book.set(rec.id, rec.code)
          }
        }
      }
    }
  })
})

// ---- L4: the reading form and finding an item by its code -----------------------------------

describe('L4: the reading form shows codes, and an item is found by its code', () => {
  const doc = board(
    [
      makeImage('i1', { code: 'K4', frameId: 'f7c1a2', assetId: 'asset-i1' }),
      makeCaption('c1', 'i1', 'Blue sleeve', { code: 'C7', frameId: 'f7c1a2' }),
      makeText('t1', 'Loose words', { code: 'X9Y' }),
      makeText('t2', 'No code here'),
    ],
    [makeFrame('f7c1a2', { name: 'Sleeves', code: 'F3' }), makeFrame('f2', { name: 'Other' })],
  )
  const md = boardToMarkdown(doc, READ)

  it('L4: boardToMarkdown writes `[K4] ^<id>` as the anchor of an item with a code, `^<id>` without', () => {
    expect(md).toContain('## Sleeves\n[F3] ^f7c1a2')
    expect(md).toContain('![cover.png](<../assets/cover.png>)\n[K4] ^i1')
    expect(md).toContain('*Caption:*\nBlue sleeve\n[C7] ^c1')
    expect(md).toContain('Loose words\n[X9Y] ^t1')
    expect(md).toContain('No code here\n^t2')
    expect(md).toContain('## Other\n^f2')
  })

  it('L4: outlineOf writes `[K4]` before `(^<id>)` on a frame with a code', () => {
    const outline = outlineOf(doc, { order: asGivenOrder })
    expect(outline).toContain('- Sleeves [F3] (^f7c1a2): 1 image, 0 texts')
    expect(outline).toContain('- Other (^f2): 0 images, 0 texts')
  })

  it('L4: partOf finds an item by its code whatever the case, and gives exactly what boardToMarkdown writes', () => {
    for (const wanted of ['K4', 'k4', 'F3', 'f3', 'C7', 'x9y', 'X9Y']) {
      const part = partOf(doc, wanted, READ)
      expect(part.found, wanted).toBe(true)
      if (part.found) expect(md.includes(part.markdown.trimEnd()), wanted).toBe(true)
    }
    const k4 = partOf(doc, 'k4', READ)
    expect(k4.found && k4.markdown).toBe('![cover.png](<../assets/cover.png>)\n[K4] ^i1\n\n*Caption:*\nBlue sleeve\n[C7] ^c1\n')
    const f3 = partOf(doc, 'F3', READ)
    expect(f3.found && f3.markdown.startsWith('## Sleeves\n[F3] ^f7c1a2')).toBe(true)
  })

  it('L4: a leading ^ means an id or an anchor, never a code', () => {
    expect(partOf(doc, '^K4', READ).found).toBe(false)
    expect(partOf(doc, '^i1', READ).found).toBe(true)
  })

  it('L4: an id wins over a code, a code over a frame name', () => {
    const tricky = board([makeText('K4', 'by id'), makeText('t9', 'by code', { code: 'K4' })], [makeFrame('fx', { name: 'M7' }), makeFrame('fy', { name: 'y', code: 'M7' })])
    const md2 = boardToMarkdown(tricky, READ)
    const byId = partOf(tricky, 'K4', READ)
    expect(byId.found && byId.markdown).toContain('by id')
    const byCode = partOf(tricky, 'M7', READ)
    expect(byCode.found && byCode.markdown.startsWith('## y\n[M7] ^fy')).toBe(true)
    for (const w of ['K4', 'M7']) {
      const p = partOf(tricky, w, READ)
      expect(p.found && md2.includes(p.markdown.trimEnd())).toBe(true)
    }
  })

  it('L4: a code nothing has is not found, and the frames listed show their codes', () => {
    const missing = partOf(doc, 'QQ', READ)
    expect(missing.found).toBe(false)
    expect(!missing.found && missing.message).toContain('- Sleeves [F3] (^f7c1a2)')
  })

  it('L4: find gives each hit its code, and the hit lines show `[K4]` before `(^<id>)`', () => {
    const found = findIn([{ file: READ.file, id: 'b1', changed: 1, doc, imageFiles: READ.imageFiles }], 'sleeve', { orderOf: () => asGivenOrder })
    const frameHit = found.hits.find((h) => h.id === 'f7c1a2')
    const captionHit = found.hits.find((h) => h.id === 'c1')
    expect(frameHit?.code).toBe('F3')
    expect(captionHit?.code).toBe('C7')
    const text = hitsToMarkdown('sleeve', found, [])
    expect(text).toContain('- Frame [F3] (^f7c1a2): Sleeves')
    expect(text).toContain('- Caption in “Sleeves” [C7] (^c1): Blue sleeve')
    const plainHits = findIn([{ file: READ.file, id: 'b1', changed: 1, doc, imageFiles: READ.imageFiles }], 'here', { orderOf: () => asGivenOrder })
    expect(plainHits.hits[0]).not.toHaveProperty('code')
    expect(hitsToMarkdown('here', plainHits, [])).toContain('- Text in no frame (^t2): No code here')
  })

  it('L4: on 50 seeded boards with codes, every part by code is a verbatim piece of boardToMarkdown', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const r = rng(seed)
      const frames = Array.from({ length: Math.floor(r() * 3) }, (_, i) => makeFrame(`f${i}`, { name: `F${i}` }))
      const objects: ObjectRecord[] = Array.from({ length: 1 + Math.floor(r() * 8) }, (_, i) =>
        r() < 0.5 ? makeText(`t${i}`, `words ${i}`, frames.length && r() < 0.5 ? { frameId: 'f0' } : {}) : makeImage(`i${i}`),
      )
      const coded = withItemCodes(null, board(objects, frames), r)
      const text = boardToMarkdown(coded, READ)
      for (const rec of recordsOf(coded)) {
        const part = partOf(coded, rec.code!.toLowerCase(), READ)
        expect(part.found, `seed ${seed} ${rec.code}`).toBe(true)
        if (part.found) {
          expect(text.includes(part.markdown.trimEnd()), `seed ${seed} ${rec.code}`).toBe(true)
          expect(part.markdown).toContain(`[${rec.code}] ^${rec.id}`)
        }
      }
    }
  })
})
