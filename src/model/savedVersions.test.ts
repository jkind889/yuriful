import { describe, expect, it } from 'vitest'
import { diffBoards } from './ops.ts'
import type { BoardState } from './ops.ts'
import { APPEARANCE_WARM, makeBoard, makeCompactText, makeFrame, makeImage, makeWire } from './opsRules.testkit.ts'
import { savedTimeline } from './savedVersions.ts'
import type { HistoryLine } from '../persistence/vaultApi.ts'

/** The board after each of 80 saves: frames, card and frame wires, appearance, words, order, removals. */
function boards(): BoardState[] {
  const out: BoardState[] = []
  let b = makeBoard({ title: 'Moodboard', frames: [makeFrame('F')], objects: [makeImage('p'), makeCompactText('a')] })
  out.push(b)
  b = { ...b, appearance: APPEARANCE_WARM }
  out.push(b)
  b = { ...b, frames: [...b.frames, makeFrame('G', { left: 600 })], objects: [...b.objects, makeCompactText('c')], wires: [makeWire('w1', 'F', 'G'), makeWire('w2', 'a', 'c', { arrow: true })] }
  out.push(b)
  for (let i = 3; i < 80; i++) {
    const objects = [...b.objects]
    if (i % 5 === 0) objects.push(makeCompactText(`n${i}`, { text: `Idea ${i}` }))
    else if (i % 5 === 1 && objects.length > 3) objects.splice(3, 1)
    else if (i % 5 === 2) objects.reverse()
    else objects[objects.findIndex((o) => o.id === 'a')] = makeCompactText('a', { text: `Words at save ${i}`, left: i })
    b = { ...b, objects, title: i === 40 ? 'Moodboard, second pass' : b.title }
    out.push(b)
  }
  return out
}

function historyOf(states: BoardState[]): HistoryLine[] {
  let before: BoardState = makeBoard()
  return states.map((s, i) => {
    const line: HistoryLine = { v: 1, at: 1000 + i, author: { kind: 'person', device: 'naky' }, base: i === 0 ? null : `rev${i - 1}`, rev: `rev${i}`, ops: diffBoards(before, s) }
    before = s
    return line
  })
}

describe('savedTimeline', () => {
  const states = boards()
  const entries = historyOf(states)

  it('replays every save exactly, forward, back and by jumps', () => {
    const at = savedTimeline(entries)
    const order = [0, 1, 2, 3, 31, 32, 33, 79, 78, 40, 2, 64, 63, 65, 0, 79, 34, 33, 32, 31]
    for (const i of [...states.keys(), ...order, ...[...states.keys()].reverse()]) expect(at(i), `save ${i}`).toEqual(states[i])
    expect(at(2).wires).toEqual([makeWire('w1', 'F', 'G'), makeWire('w2', 'a', 'c', { arrow: true })])
    expect(at(1).appearance).toEqual(APPEARANCE_WARM)
    expect(at(40).title).toBe('Moodboard, second pass')
  })

  it('answers frozen boards that share unchanged records instead of copying the board at every save', () => {
    const at = savedTimeline(entries)
    const before = JSON.stringify(entries)
    const b = at(50)
    expect(Object.isFrozen(b) && Object.isFrozen(b.objects) && Object.isFrozen(b.objects[0])).toBe(true)
    expect(() => (b.objects as unknown[]).push(1)).toThrow()
    expect(at(41).frames[0]).toBe(at(42).frames[0])
    expect(at(10)).toEqual(states[10])
    expect(JSON.stringify(entries)).toBe(before)
  })

  it('takes an empty history as normal, and refuses a save that is not there', () => {
    const none = savedTimeline([])
    expect(() => none(0)).toThrow('This board has no saved versions yet.')
    const at = savedTimeline(entries)
    for (const bad of [-1, 80, 1.5, Number.NaN]) expect(() => at(bad)).toThrow(RangeError)
    expect(() => at(80)).toThrow('There is no save 81: this board has 80 saved versions.')
  })

  it('refuses a broken history before anything is shown, naming the save', () => {
    const broken = structuredClone(entries)
    broken[7]!.ops = [{ op: 'remove', stack: 'object', id: 'nothing-here', was: { record: makeCompactText('nothing-here'), after: null } }]
    expect(() => savedTimeline(broken)).toThrow(/^This history is broken: save 8 of 80 does not follow from the save before \(.*nothing-here/)
    expect(() => savedTimeline(entries.slice(1))).toThrow(/save 2 of 79/) // save 1 only sets the appearance
    expect(() => savedTimeline({} as never)).toThrow('not a list of saves')
  })
})
