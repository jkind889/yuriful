import { describe, expect, it } from 'vitest'
import { createRng } from '../opsRules.testkit.ts'
import { mergeNoteLines } from './noteMerge.ts'

describe('T3 / N7: 3-way line-by-line merge worked examples (all 10 rows)', () => {
  it('row 1: local fixes typo in line 2 + external adds a line at the end -> both kept, no conflict', () => {
    const base = 'Line 1\nLine two typoo\nLine 3'
    const local = 'Line 1\nLine two typo\nLine 3'
    const external = 'Line 1\nLine two typoo\nLine 3\nLine 4 added outside'

    const res = mergeNoteLines(base, local, external)
    expect(res.text).toBe('Line 1\nLine two typo\nLine 3\nLine 4 added outside')
    expect(res.hasConflicts).toBe(false)
    expect(res.markedLines).toEqual([])
  })

  it('row 2: local edits line 2 + external edits line 5 -> both kept, no conflict', () => {
    const base = 'L1\nL2\nL3\nL4\nL5'
    const local = 'L1\nL2 mine\nL3\nL4\nL5'
    const external = 'L1\nL2\nL3\nL4\nL5 theirs'

    const res = mergeNoteLines(base, local, external)
    expect(res.text).toBe('L1\nL2 mine\nL3\nL4\nL5 theirs')
    expect(res.hasConflicts).toBe(false)
    expect(res.markedLines).toEqual([])
  })

  it('row 3: both change line 2 differently -> local stays, external placed directly beneath marked changedOutside', () => {
    const base = 'L1\nL2\nL3'
    const local = 'L1\nL2 local edit\nL3'
    const external = 'L1\nL2 external edit\nL3'

    const res = mergeNoteLines(base, local, external)
    expect(res.text).toBe('L1\nL2 local edit\nL2 external edit\nL3')
    expect(res.hasConflicts).toBe(true)
    expect(res.lines[1]).toEqual({ text: 'L2 local edit', changedOutside: false })
    expect(res.lines[2]).toEqual({ text: 'L2 external edit', changedOutside: true })
    expect(res.markedLines).toEqual([2])
  })

  it('row 4: both make the identical edit to line 2 -> one line, not marked', () => {
    const base = 'L1\nL2\nL3'
    const local = 'L1\nL2 fixed\nL3'
    const external = 'L1\nL2 fixed\nL3'

    const res = mergeNoteLines(base, local, external)
    expect(res.text).toBe('L1\nL2 fixed\nL3')
    expect(res.hasConflicts).toBe(false)
    expect(res.markedLines).toEqual([])
  })

  it('row 5: local edits line 2 + external deletes line 2 -> local line stays, marked changedOutside', () => {
    const base = 'L1\nL2\nL3'
    const local = 'L1\nL2 edited\nL3'
    const external = 'L1\nL3'

    const res = mergeNoteLines(base, local, external)
    expect(res.text).toBe('L1\nL2 edited\nL3')
    expect(res.hasConflicts).toBe(true)
    expect(res.lines[1]).toEqual({ text: 'L2 edited', changedOutside: true })
    expect(res.markedLines).toEqual([1])
  })

  it('row 6: local deletes line 4 + external edits line 4 -> external line stays, marked changedOutside', () => {
    const base = 'L1\nL2\nL3\nL4\nL5'
    const local = 'L1\nL2\nL3\nL5'
    const external = 'L1\nL2\nL3\nL4 updated outside\nL5'

    const res = mergeNoteLines(base, local, external)
    expect(res.text).toBe('L1\nL2\nL3\nL4 updated outside\nL5')
    expect(res.hasConflicts).toBe(true)
    expect(res.lines[3]).toEqual({ text: 'L4 updated outside', changedOutside: true })
    expect(res.markedLines).toEqual([3])
  })

  it('row 7: local touches nothing in two paragraphs + external swaps them -> external order wins cleanly', () => {
    const base = 'First paragraph\n\nSecond paragraph'
    const local = base
    const external = 'Second paragraph\n\nFirst paragraph'

    const res = mergeNoteLines(base, local, external)
    expect(res.text).toBe(external)
    expect(res.hasConflicts).toBe(false)
    expect(res.markedLines).toEqual([])
  })

  it('row 8: local types one word in one line + external rewrites the whole note -> external note with local changed line kept beside theirs, marked', () => {
    const base = 'Intro sentence\nWarm grain on the cover\nClosing thought'
    const local = 'Intro sentence\nWarm matte grain on the cover\nClosing thought'
    const external = 'Completely rewritten first line\nCompletely rewritten second line\nCompletely rewritten third line'

    const res = mergeNoteLines(base, local, external)
    const texts = res.lines.map((l) => l.text)
    expect(texts).toContain('Completely rewritten first line')
    expect(texts).toContain('Completely rewritten second line')
    expect(texts).toContain('Completely rewritten third line')
    expect(texts).toContain('Warm matte grain on the cover')
    // Untouched old lines from base are not resurrected
    expect(texts).not.toContain('Intro sentence')
    expect(texts).not.toContain('Closing thought')
    expect(res.hasConflicts).toBe(true)
    const localIdx = texts.indexOf('Warm matte grain on the cover')
    expect(res.lines[localIdx]!.changedOutside).toBe(true)
  })

  it('row 9: caret in the middle of a word + external adds or deletes lines above -> caret stays in the exact same word', () => {
    const base = 'Header\nWarm grain cover\nFooter'
    const local = 'Header\nWarm grain cover\nFooter'
    // Caret right between 'gr' and 'ain' in 'grain'
    const wordIdx = local.indexOf('grain')
    const caretInWord = wordIdx + 2
    expect(local.slice(caretInWord, caretInWord + 3)).toBe('ain')

    const extAdded = 'New line A\nNew line B\nHeader\nWarm grain cover\nFooter'
    const resAdd = mergeNoteLines(base, local, extAdded, caretInWord)
    expect(resAdd.text).toBe(extAdded)
    expect(resAdd.text.slice(resAdd.caret - 2, resAdd.caret + 3)).toBe('grain')

    const extDeleted = 'Warm grain cover\nFooter'
    const resDel = mergeNoteLines(base, local, extDeleted, caretInWord)
    expect(resDel.text).toBe(extDeleted)
    expect(resDel.text.slice(resDel.caret - 2, resDel.caret + 3)).toBe('grain')
  })

  it('row 10: reverting local back to base keeps external changes intact (model basis for local-only undo)', () => {
    const base = 'L1\nL2\nL3'
    const local = 'L1\nL2 my typing\nL3'
    const external = 'L1\nL2\nL3\nL4 from Obsidian'

    const duringEdit = mergeNoteLines(base, local, external)
    expect(duringEdit.text).toBe('L1\nL2 my typing\nL3\nL4 from Obsidian')

    const afterLocalUndo = mergeNoteLines(base, base, external)
    expect(afterLocalUndo.text).toBe(external)
    expect(afterLocalUndo.hasConflicts).toBe(false)
  })

  it('preserves CRLF line endings and trailing newline when present', () => {
    const base = 'A\r\nB\r\nC\r\n'
    const local = 'A\r\nB-local\r\nC\r\n'
    const external = 'A\r\nB\r\nC-ext\r\n'

    const res = mergeNoteLines(base, local, external)
    expect(res.text).toBe('A\r\nB-local\r\nC-ext\r\n')
    expect(res.hasConflicts).toBe(false)
  })
})

describe('Review regressions: adjacent conflicts, untouched deletions, and reordered caret tracking', () => {
  it('5a. adjacent line conflicts place each external line directly beneath its corresponding local line (T3)', () => {
    const base = 'Drums soft\nBass quiet'
    const local = 'Drums sharp\nBass loud'
    const external = 'Drums wide\nBass heavy'

    const res = mergeNoteLines(base, local, external)
    expect(res.text).toBe('Drums sharp\nDrums wide\nBass loud\nBass heavy')
    expect(res.lines).toEqual([
      { text: 'Drums sharp', changedOutside: false },
      { text: 'Drums wide', changedOutside: true },
      { text: 'Bass loud', changedOutside: false },
      { text: 'Bass heavy', changedOutside: true },
    ])
    expect(res.markedLines).toEqual([1, 3])
    expect(res.hasConflicts).toBe(true)
  })

  it('5b. partial edit against whole-paragraph deletion drops untouched lines instead of resurrecting them', () => {
    // External deletes whole 2-line paragraph while local edited only line 1
    const resExtDel = mergeNoteLines('Warm drums\nQuiet bass', 'Bright drums\nQuiet bass', '')
    expect(resExtDel.text).toBe('Bright drums')
    expect(resExtDel.lines).toEqual([{ text: 'Bright drums', changedOutside: true }])
    expect(resExtDel.markedLines).toEqual([0])
    expect(resExtDel.hasConflicts).toBe(true)

    // Symmetric: local deletes whole 2-line paragraph while external edited only line 1
    const resLocDel = mergeNoteLines('Warm drums\nQuiet bass', '', 'Bright drums\nQuiet bass')
    expect(resLocDel.text).toBe('Bright drums')
    expect(resLocDel.lines).toEqual([{ text: 'Bright drums', changedOutside: true }])
    expect(resLocDel.markedLines).toEqual([0])
    expect(resLocDel.hasConflicts).toBe(true)

    // Overlapping 3-line hunk with untouched outer lines on opposite sides
    const resPartial = mergeNoteLines('A\nB\nC', 'A\nB-local\nC-local', 'A-ext\nB-ext\nC')
    expect(resPartial.lines).toEqual([
      { text: 'A-ext', changedOutside: false },
      { text: 'B-local', changedOutside: false },
      { text: 'B-ext', changedOutside: true },
      { text: 'C-local', changedOutside: false },
    ])
    expect(resPartial.markedLines).toEqual([2])
    expect(resPartial.hasConflicts).toBe(true)
  })

  it('7. caret tracks the user line across an outside paragraph reorder', () => {
    const base = 'Warm grain\n\nQuiet guitars\n'
    const local = base
    const external = 'Quiet guitars\n\nWarm grain\n'

    // Caret at offset 2 (`Wa|rm grain`) follows Warm grain to offset 17
    const resFirst = mergeNoteLines(base, local, external, 2)
    expect(resFirst.text).toBe(external)
    expect(resFirst.caret).toBe(17)
    expect(resFirst.text.slice(resFirst.caret - 2, resFirst.caret + 8)).toBe('Warm grain')

    // Caret at offset 14 (`Qu|iet guitars`) follows Quiet guitars to offset 2
    const resSecond = mergeNoteLines(base, local, external, 14)
    expect(resSecond.text).toBe(external)
    expect(resSecond.caret).toBe(2)
    expect(resSecond.text.slice(resSecond.caret - 2, resSecond.caret + 11)).toBe('Quiet guitars')

    // Duplicate line where one copy stays put and the other moves: caret follows the moved copy
    const dupBase = 'Same line\n\nMiddle\n\nSame line\n'
    const dupExt = 'Middle\n\nSame line\n\nSame line\n'
    const resDup = mergeNoteLines(dupBase, dupBase, dupExt, 3)
    expect(resDup.text).toBe(dupExt)
    expect(resDup.text.slice(resDup.caret - 3, resDup.caret + 6)).toBe('Same line')
  })
})

describe('N7: 200-seed randomized 3-way merge invariants (no silent data loss, caret safety)', () => {
  it('never drops a uniquely added/modified line from either side and always keeps caret in bounds and on user word', () => {
    const rng = createRng(5202)
    for (let seed = 0; seed < 200; seed++) {
      const baseCount = rng.int(1, 14)
      const baseLines = Array.from({ length: baseCount }, (_, i) => `base-${seed}-line-${i}`)

      // Build local edits with unique marker lines
      const localLines = [...baseLines]
      const localUniqueAdded: string[] = []
      const localOps = rng.int(0, 4)
      for (let k = 0; k < localOps; k++) {
        const op = rng.int(0, 2)
        if (op === 0 && localLines.length > 0) {
          // edit a line
          const idx = rng.int(0, localLines.length - 1)
          const tag = `LOCAL_${seed}_${k}_word`
          localLines[idx] = tag
          localUniqueAdded.push(tag)
        } else if (op === 1) {
          // insert a line
          const idx = rng.int(0, localLines.length)
          const tag = `LOCAL_INS_${seed}_${k}_word`
          localLines.splice(idx, 0, tag)
          localUniqueAdded.push(tag)
        } else if (localLines.length > 1) {
          // delete a line (avoid deleting a tag we just added so we know what survived in local)
          const idx = rng.int(0, localLines.length - 1)
          if (!localLines[idx]!.startsWith('LOCAL_')) {
            localLines.splice(idx, 1)
          }
        }
      }

      // Build external edits with unique marker lines
      const extLines = [...baseLines]
      const extUniqueAdded: string[] = []
      const extOps = rng.int(0, 4)
      for (let k = 0; k < extOps; k++) {
        const op = rng.int(0, 2)
        if (op === 0 && extLines.length > 0) {
          const idx = rng.int(0, extLines.length - 1)
          const tag = `EXT_${seed}_${k}_word`
          extLines[idx] = tag
          extUniqueAdded.push(tag)
        } else if (op === 1) {
          const idx = rng.int(0, extLines.length)
          const tag = `EXT_INS_${seed}_${k}_word`
          extLines.splice(idx, 0, tag)
          extUniqueAdded.push(tag)
        } else if (extLines.length > 1) {
          const idx = rng.int(0, extLines.length - 1)
          if (!extLines[idx]!.startsWith('EXT_')) {
            extLines.splice(idx, 1)
          }
        }
      }

      const base = baseLines.join('\n')
      const local = localLines.join('\n')
      const external = extLines.join('\n')

      // Place caret on a locally added line when present, or a random offset
      let caret = rng.int(0, local.length)
      let anchoredWord: string | null = null
      if (localUniqueAdded.length > 0) {
        const target = localUniqueAdded[0]!
        const pos = local.indexOf(target)
        if (pos >= 0) {
          caret = pos + 3
          anchoredWord = target
        }
      }

      const res = mergeNoteLines(base, local, external, caret)

      // Invariant 1: caret is always an integer in [0, res.text.length]
      expect(Number.isInteger(res.caret), `seed=${seed} integer caret`).toBe(true)
      expect(res.caret, `seed=${seed} caret >= 0`).toBeGreaterThanOrEqual(0)
      expect(res.caret, `seed=${seed} caret <= len`).toBeLessThanOrEqual(res.text.length)

      // Invariant 2: no silent data loss of unique lines still present in local or external
      const outTexts = new Set(res.lines.map((l) => l.text))
      for (const tag of localUniqueAdded) {
        if (localLines.includes(tag)) {
          expect(outTexts.has(tag), `seed=${seed} kept local line ${tag}`).toBe(true)
        }
      }
      for (const tag of extUniqueAdded) {
        if (extLines.includes(tag)) {
          expect(outTexts.has(tag), `seed=${seed} kept external line ${tag}`).toBe(true)
        }
      }

      // Invariant 3: lines array joins to res.text
      expect(res.lines.map((l) => l.text).join('\n'), `seed=${seed} lines match text`).toBe(res.text)

      // Invariant 4: markedLines matches lines with changedOutside === true
      const expectedMarked = res.lines.flatMap((l, idx) => (l.changedOutside ? [idx] : []))
      expect(res.markedLines, `seed=${seed} markedLines`).toEqual(expectedMarked)

      // Invariant 5: if caret was inside a locally edited/added word, it remains at offset 3 inside that exact word
      if (anchoredWord && localLines.includes(anchoredWord)) {
        expect(res.text.slice(res.caret - 3, res.caret - 3 + anchoredWord.length), `seed=${seed} caret stayed on word`).toBe(anchoredWord)
      }
    }
  })
})
