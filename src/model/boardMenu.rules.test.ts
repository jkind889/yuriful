/**
 * Slice 3d ("the menu in the header", docs/agent-canvas-slice-3-plan.md):
 * pure rules for `menuRows(rows, openFile)` (rules B1, B8 to B10, B16;
 * "Settled before the tests of 3d were written", point 3).
 *
 * Imports `menuRows` from `src/model/boardAddress.ts`, which is built from these tests.
 */
import { describe, expect, it } from 'vitest'
import type { BoardRow } from '../persistence/vaultApi.ts'
import { addressOf, menuRows, withOpenBoard } from './boardAddress.ts'

const T0 = new Date(2026, 11, 7, 12, 0).getTime()

function okRow(file: string, id: string, title: string, changed = T0): BoardRow {
  return { file, id, title, changed, state: 'ok', pending: 0 }
}

function nonOkRow(file: string, state: 'unreadable' | 'newer' | 'busy', changed = T0): BoardRow {
  return { file, id: null, title: null, changed, state, pending: 0 }
}

describe('B16, point 3: menuRows', () => {
  it('B16, point 3: returns an empty list when the folder has no rows (openFile null or set)', () => {
    expect(menuRows([], null)).toEqual([])
    expect(menuRows([], 'Moodboard.board.jsonl')).toEqual([])
  })

  it('B16, point 3: returns one row with its title, address, current flag, showFile false, and why null', () => {
    const rows = [okRow('Sleeves.board.jsonl', 'id-sleeves', 'Sleeves', T0)]

    expect(menuRows(rows, 'Sleeves.board.jsonl')).toEqual([
      {
        file: 'Sleeves.board.jsonl',
        name: 'Sleeves',
        address: '/b/Sleeves',
        current: true,
        showFile: false,
        why: null,
      },
    ])

    expect(menuRows(rows, null)).toEqual([
      {
        file: 'Sleeves.board.jsonl',
        name: 'Sleeves',
        address: '/b/Sleeves',
        current: false,
        showFile: false,
        why: null,
      },
    ])
  })

  it('B16, B8, point 3: keeps all eight rows in newest-first order when the folder holds exactly eight', () => {
    const rows = Array.from({ length: 8 }, (_, index) => {
      const n = index + 1
      return okRow(`Board ${n}.board.jsonl`, `id-${n}`, `Board ${n}`, T0 + n * 1_000)
    })

    const result = menuRows(rows, 'Board 5.board.jsonl')
    expect(result).toHaveLength(8)
    expect(result.map((r) => r.file)).toEqual([
      'Board 8.board.jsonl',
      'Board 7.board.jsonl',
      'Board 6.board.jsonl',
      'Board 5.board.jsonl',
      'Board 4.board.jsonl',
      'Board 3.board.jsonl',
      'Board 2.board.jsonl',
      'Board 1.board.jsonl',
    ])
    expect(result.map((r) => r.current)).toEqual([false, false, false, true, false, false, false, false])
  })

  it('B16, B8, point 3: keeps only the eight most recently changed rows for nine and twenty boards', () => {
    const nine = Array.from({ length: 9 }, (_, index) => {
      const n = index + 1
      return okRow(`Board ${n}.board.jsonl`, `id-${n}`, `Board ${n}`, T0 + n * 1_000)
    })
    const nineResult = menuRows(nine, 'Board 9.board.jsonl')
    expect(nineResult).toHaveLength(8)
    expect(nineResult.map((r) => r.name)).toEqual([
      'Board 9',
      'Board 8',
      'Board 7',
      'Board 6',
      'Board 5',
      'Board 4',
      'Board 3',
      'Board 2',
    ])

    const twenty = Array.from({ length: 20 }, (_, index) => {
      const n = index + 1
      return okRow(`Issue ${String(n).padStart(2, '0')}.board.jsonl`, `id-${n}`, `Issue ${n}`, T0 + n * 1_000)
    })
    const twentyResult = menuRows(twenty, null)
    expect(twentyResult).toHaveLength(8)
    expect(twentyResult.map((r) => r.name)).toEqual([
      'Issue 20',
      'Issue 19',
      'Issue 18',
      'Issue 17',
      'Issue 16',
      'Issue 15',
      'Issue 14',
      'Issue 13',
    ])
  })

  it('B16, B8, point 3: breaks same-timestamp ties in file-name order, including across the 8th/9th cut-off', () => {
    // Seven newer boards plus four older boards all sharing one timestamp: only the first by file name
    // fits into slot 8, and the other three drop off. Two newer boards also share a timestamp.
    const rows: BoardRow[] = [
      okRow('Zebra.board.jsonl', 'id-z', 'Zebra', T0 + 50_000),
      okRow('Alpha.board.jsonl', 'id-a', 'Alpha', T0 + 50_000),
      okRow('Top.board.jsonl', 'id-top', 'Top', T0 + 60_000),
      okRow('Mid 1.board.jsonl', 'id-m1', 'Mid 1', T0 + 40_000),
      okRow('Mid 2.board.jsonl', 'id-m2', 'Mid 2', T0 + 30_000),
      okRow('Mid 3.board.jsonl', 'id-m3', 'Mid 3', T0 + 20_000),
      okRow('Mid 4.board.jsonl', 'id-m4', 'Mid 4', T0 + 10_000),
      // Four boards tied at T0: "Cut B" through "Cut D" must fall outside the eight, leaving "Cut A" in slot 8.
      okRow('Cut D.board.jsonl', 'id-d', 'Cut D', T0),
      okRow('Cut B.board.jsonl', 'id-b', 'Cut B', T0),
      okRow('Cut C.board.jsonl', 'id-c', 'Cut C', T0),
      okRow('Cut A.board.jsonl', 'id-ca', 'Cut A', T0),
    ]

    const result = menuRows(rows, null)
    expect(result.map((r) => r.file)).toEqual([
      'Top.board.jsonl',
      'Alpha.board.jsonl',
      'Zebra.board.jsonl',
      'Mid 1.board.jsonl',
      'Mid 2.board.jsonl',
      'Mid 3.board.jsonl',
      'Mid 4.board.jsonl',
      'Cut A.board.jsonl',
    ])
  })

  it('B16, point 3: marks current only when openFile is among the eight (first, middle, eighth; not ninth, null, missing, or wrong case)', () => {
    const rows = Array.from({ length: 9 }, (_, index) => {
      const n = index + 1
      return okRow(`Board ${n}.board.jsonl`, `id-${n}`, `Board ${n}`, T0 + n * 1_000)
    })

    // First (newest: Board 9)
    expect(menuRows(rows, 'Board 9.board.jsonl').map((r) => r.current)).toEqual([
      true,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
    ])

    // Eighth (Board 2)
    expect(menuRows(rows, 'Board 2.board.jsonl').map((r) => r.current)).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      true,
    ])

    // Ninth (Board 1): must NOT be added as a ninth item, and nothing is marked current.
    const ninthOpen = menuRows(rows, 'Board 1.board.jsonl')
    expect(ninthOpen).toHaveLength(8)
    expect(ninthOpen.some((r) => r.file === 'Board 1.board.jsonl')).toBe(false)
    expect(ninthOpen.every((r) => !r.current)).toBe(true)

    // Null (new board at /new), missing file, or wrong capitals: nothing is marked current.
    expect(menuRows(rows, null).every((r) => !r.current)).toBe(true)
    expect(menuRows(rows, 'Deleted.board.jsonl').every((r) => !r.current)).toBe(true)
    expect(menuRows(rows, 'board 9.board.jsonl').every((r) => !r.current)).toBe(true)
  })

  it('B16, B9, point 3: sets showFile across the whole folder — both inside the eight and one inside with its match outside', () => {
    const rows: BoardRow[] = [
      okRow('Moodboard.board.jsonl', 'id-m1', 'Moodboard', T0 + 100_000),
      okRow('Moodboard 2.board.jsonl', 'id-m2', 'Moodboard', T0 + 90_000),
      okRow('Lowercase.board.jsonl', 'id-lower', 'moodboard', T0 + 80_000),
      okRow('Trailing.board.jsonl', 'id-space', 'Moodboard ', T0 + 70_000),
      // Sleeves is inside the eight; Sleeves 2 is 10th (outside the eight), so Sleeves must still showFile.
      okRow('Sleeves.board.jsonl', 'id-s1', 'Sleeves', T0 + 60_000),
      okRow('Unique 1.board.jsonl', 'id-u1', 'Unique 1', T0 + 50_000),
      okRow('Unique 2.board.jsonl', 'id-u2', 'Unique 2', T0 + 40_000),
      okRow('Unique 3.board.jsonl', 'id-u3', 'Unique 3', T0 + 30_000),
      // Outside the eight:
      okRow('Outside only.board.jsonl', 'id-o1', 'Outside only', T0 + 20_000),
      okRow('Sleeves 2.board.jsonl', 'id-s2', 'Sleeves', T0 + 10_000),
    ]

    const result = menuRows(rows, 'Moodboard 2.board.jsonl')
    expect(result).toHaveLength(8)
    expect(result.map((r) => [r.file, r.showFile])).toEqual([
      ['Moodboard.board.jsonl', true],
      ['Moodboard 2.board.jsonl', true],
      ['Lowercase.board.jsonl', false],
      ['Trailing.board.jsonl', false],
      ['Sleeves.board.jsonl', true],
      ['Unique 1.board.jsonl', false],
      ['Unique 2.board.jsonl', false],
      ['Unique 3.board.jsonl', false],
    ])
  })

  it('B16, B10, point 3: maps ok, unreadable, newer, and busy rows to the list’s name, address, current, showFile, and why words', () => {
    const rows: BoardRow[] = [
      okRow('Healthy.board.jsonl', 'id-h', 'Healthy', T0 + 40_000),
      nonOkRow('Broken.board.jsonl', 'unreadable', T0 + 30_000),
      nonOkRow('Future.board.jsonl', 'newer', T0 + 20_000),
      nonOkRow('Held.board.jsonl', 'busy', T0 + 10_000),
      nonOkRow('Another broken.board.jsonl', 'unreadable', T0),
    ]

    expect(menuRows(rows, 'Broken.board.jsonl')).toEqual([
      {
        file: 'Healthy.board.jsonl',
        name: 'Healthy',
        address: '/b/Healthy',
        current: false,
        showFile: false,
        why: null,
      },
      {
        file: 'Broken.board.jsonl',
        name: 'Broken.board.jsonl',
        address: '/b/Broken',
        current: true,
        showFile: false,
        why: 'can’t be read',
      },
      {
        file: 'Future.board.jsonl',
        name: 'Future.board.jsonl',
        address: '/b/Future',
        current: false,
        showFile: false,
        why: 'saved by a newer Yuriful',
      },
      {
        file: 'Held.board.jsonl',
        name: 'Held.board.jsonl',
        address: '/b/Held',
        current: false,
        showFile: false,
        why: 'open in another program',
      },
      {
        file: 'Another broken.board.jsonl',
        name: 'Another broken.board.jsonl',
        address: '/b/Another%20broken',
        current: false,
        showFile: false,
        why: 'can’t be read',
      },
    ])
  })

  it('B16, point 3: names an ok board with an empty or null title by its file name with why null', () => {
    const emptyTitle = okRow('Nameless.board.jsonl', 'id-empty', '', T0 + 10_000)
    const nullTitle: BoardRow = { file: 'Null title.board.jsonl', id: 'id-null', title: null, changed: T0, state: 'ok', pending: 0 }

    expect(menuRows([emptyTitle, nullTitle], 'Nameless.board.jsonl')).toEqual([
      {
        file: 'Nameless.board.jsonl',
        name: 'Nameless.board.jsonl',
        address: '/b/Nameless',
        current: true,
        showFile: false,
        why: null,
      },
      {
        file: 'Null title.board.jsonl',
        name: 'Null title.board.jsonl',
        address: '/b/Null%20title',
        current: false,
        showFile: false,
        why: null,
      },
    ])
  })

  it('B16, point 3: returns the same result for jumbled input orders and does not mutate the input array', () => {
    const canonical: BoardRow[] = [
      okRow('A.board.jsonl', 'id-a', 'Shared', T0 + 90_000),
      okRow('B.board.jsonl', 'id-b', 'Beta', T0 + 80_000),
      okRow('C.board.jsonl', 'id-c', 'Gamma', T0 + 70_000),
      okRow('D.board.jsonl', 'id-d', 'Delta', T0 + 70_000),
      okRow('E.board.jsonl', 'id-e', 'Epsilon', T0 + 60_000),
      nonOkRow('F.board.jsonl', 'unreadable', T0 + 50_000),
      nonOkRow('G.board.jsonl', 'newer', T0 + 40_000),
      nonOkRow('H.board.jsonl', 'busy', T0 + 30_000),
      okRow('I.board.jsonl', 'id-i', 'Shared', T0 + 20_000),
      okRow('J.board.jsonl', 'id-j', 'Oldest', T0 + 10_000),
    ]
    const expected = menuRows(canonical, 'D.board.jsonl')

    const reversed = [...canonical].reverse()
    const jumbled: BoardRow[] = [
      canonical[5]!,
      canonical[9]!,
      canonical[0]!,
      canonical[3]!,
      canonical[7]!,
      canonical[2]!,
      canonical[8]!,
      canonical[1]!,
      canonical[6]!,
      canonical[4]!,
    ]
    const jumbledSnapshot = [...jumbled]

    expect(menuRows(reversed, 'D.board.jsonl')).toEqual(expected)
    expect(menuRows(jumbled, 'D.board.jsonl')).toEqual(expected)
    expect(jumbled).toEqual(jumbledSnapshot)
  })

  it('B16, B1, point 3: derives each row’s address via addressOf for spaces, punctuation, dots, and non-ASCII names', () => {
    const files = [
      'Tour posters.board.jsonl',
      'Why?.board.jsonl',
      'Track #1.board.jsonl',
      '100% pure.board.jsonl',
      'v1.2.board.jsonl',
      'Überblick 東京.board.jsonl',
    ]
    const rows = files.map((file, index) => okRow(file, `id-${index}`, `Title ${index}`, T0 - index * 1_000))

    const result = menuRows(rows, null)
    expect(result.map((r) => r.address)).toEqual(files.map((file) => addressOf(file)))
  })

  it('B16, B9, settled while the tests were written, point 2: a row already named by its file never shows its file a second time', () => {
    // Two ok boards with empty titles share the title "" (showsFile counts them), but each is named by its file already.
    const rows: BoardRow[] = [
      okRow('Blank one.board.jsonl', 'id-b1', '', T0 + 20_000),
      okRow('Blank two.board.jsonl', 'id-b2', '', T0 + 10_000),
      okRow('Shared.board.jsonl', 'id-s1', 'Shared', T0 + 5_000),
      okRow('Shared 2.board.jsonl', 'id-s2', 'Shared', T0),
    ]

    expect(menuRows(rows, null).map((r) => [r.name, r.showFile])).toEqual([
      ['Blank one.board.jsonl', false],
      ['Blank two.board.jsonl', false],
      ['Shared', true],
      ['Shared', true],
    ])
  })
})

/**
 * The menu's own row while it is open (the coordinator's rules F1 to F3, after the review of 3d): the row
 * that was marked when the answer came is this tab's board, named as the name field has it now and linked
 * to the page's own address now; every other row is as the answer gave it.
 */
describe('F1 to F3: withOpenBoard', () => {
  const answer: BoardRow[] = [
    okRow('Sleeves.board.jsonl', 'id-sleeves', 'Sleeves', T0 + 20_000),
    okRow('Moodboard.board.jsonl', 'id-mood', 'Moodboard', T0 + 10_000),
    nonOkRow('Broken.board.jsonl', 'unreadable', T0),
  ]

  it('F1: before the rename is saved, the marked row takes the name field’s name and keeps the address the page has', () => {
    const rows = withOpenBoard(menuRows(answer, 'Sleeves.board.jsonl'), 'Sleeve edits', '/b/Sleeves')
    expect(rows[0]).toEqual({ file: 'Sleeves.board.jsonl', name: 'Sleeve edits', address: '/b/Sleeves', current: true, showFile: false, why: null })
  })

  it('F1: once the address has followed the rename, the marked row links to it and stays marked', () => {
    const rows = withOpenBoard(menuRows(answer, 'Sleeves.board.jsonl'), 'Sleeve edits', '/b/Sleeve%20edits')
    expect(rows[0]).toEqual({ file: 'Sleeve edits.board.jsonl', name: 'Sleeve edits', address: '/b/Sleeve%20edits', current: true, showFile: false, why: null })
  })

  it('F1: a board whose name field is empty is named by its file now, as the list names one without a title, and never shows it twice', () => {
    const rows = withOpenBoard(menuRows(answer, 'Sleeves.board.jsonl'), '', '/b/Sleeves')
    expect(rows[0]!.name).toBe('Sleeves.board.jsonl')
    expect(rows[0]!.showFile).toBe(false)
    const shared: BoardRow[] = [okRow('Sleeves.board.jsonl', 'id-1', 'Sleeves', T0 + 1), okRow('Sleeves 2.board.jsonl', 'id-2', 'Sleeves', T0)]
    expect(withOpenBoard(menuRows(shared, 'Sleeves.board.jsonl'), '', '/b/Sleeves')[0]!.showFile).toBe(false)
  })

  it('F2: a row that showed its file for a shared title still does, the file of the address now', () => {
    const shared: BoardRow[] = [okRow('Sleeves.board.jsonl', 'id-1', 'Sleeves', T0 + 1), okRow('Sleeves 2.board.jsonl', 'id-2', 'Sleeves', T0)]
    const rows = withOpenBoard(menuRows(shared, 'Sleeves.board.jsonl'), 'Sleeve edits', '/b/Sleeve%20edits')
    expect(rows.map((r) => [r.name, r.file, r.showFile, r.current])).toEqual([
      ['Sleeve edits', 'Sleeve edits.board.jsonl', true, true],
      ['Sleeves', 'Sleeves 2.board.jsonl', true, false],
    ])
  })

  it('F2: every other row is exactly as the answer gave it', () => {
    const given = menuRows(answer, 'Sleeves.board.jsonl')
    const rows = withOpenBoard(given, 'Sleeve edits', '/b/Sleeve%20edits')
    expect(rows.slice(1)).toEqual(given.slice(1))
  })

  it('F3: with no row marked when the answer came, nothing changes, whatever the address is now', () => {
    const given = menuRows(answer, null)
    expect(withOpenBoard(given, 'Tour posters', '/b/Tour%20posters')).toEqual(given)
    expect(withOpenBoard(given, 'Tour posters', '/new')).toEqual(given)
  })

  it('F1, F2: a marked row the answer gave a reason keeps its name, file and reason; the field of a board opened read-only holds no title of its own', () => {
    const given = menuRows(answer, 'Broken.board.jsonl')
    const rows = withOpenBoard(given, 'Untitled board', '/b/Broken')
    expect(rows).toEqual(given)
    expect(rows[2]).toEqual({ file: 'Broken.board.jsonl', name: 'Broken.board.jsonl', address: '/b/Broken', current: true, showFile: false, why: 'can’t be read' })
  })

  it('F1: does not change the rows it is given', () => {
    const given = menuRows(answer, 'Sleeves.board.jsonl')
    const copy = structuredClone(given)
    withOpenBoard(given, 'Sleeve edits', '/b/Sleeve%20edits')
    expect(given).toEqual(copy)
  })
})
