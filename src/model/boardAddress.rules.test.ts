/**
 * Slice 3c-1 ("seeing and opening boards", docs/agent-canvas-slice-3-plan.md):
 * pure address, landing, timestamp, and shared-title rules (B1, B2, B8, B9;
 * "Settled before the tests of 3c were written", point 1).
 *
 * Imports from `src/model/boardAddress.ts`, which is built from these tests.
 */
import { describe, expect, it } from 'vitest'
import type { BoardRow } from '../persistence/vaultApi.ts'
import { addressOf, dayOf, landing, placeOf, rowActions, showsFile, whenChanged } from './boardAddress.ts'

const T0 = new Date(2026, 11, 7, 12, 0).getTime()

function okRow(file: string, id: string, title: string, changed = T0): BoardRow {
  return { file, id, title, changed, state: 'ok', pending: 0 }
}

function nonOkRow(file: string, state: 'unreadable' | 'newer' | 'busy', changed = T0): BoardRow {
  return { file, id: null, title: null, changed, state, pending: 0 }
}

function localTime(year: number, month: number, day: number, hour = 0, minute = 0): number {
  return new Date(year, month, day, hour, minute, 0, 0).getTime()
}

// =================================================================================================
// 1. addressOf and placeOf (B1, point 1)
// =================================================================================================

describe('point 1, B1: addressOf and placeOf', () => {
  it('B1, point 1: literal board file names produce encoded /b/<name> addresses without .board.jsonl', () => {
    expect(addressOf('Moodboard.board.jsonl')).toBe('/b/Moodboard')
    expect(addressOf('Tour posters.board.jsonl')).toBe('/b/Tour%20posters')
    expect(addressOf('Album rev 2.board.jsonl')).toBe('/b/Album%20rev%202')
    expect(addressOf('Why?.board.jsonl')).toBe('/b/Why%3F')
    expect(addressOf('Track #1.board.jsonl')).toBe('/b/Track%20%231')
    expect(addressOf('100% pure.board.jsonl')).toBe('/b/100%25%20pure')
    expect(addressOf('Type & colour.board.jsonl')).toBe('/b/Type%20%26%20colour')
    expect(addressOf('A+B.board.jsonl')).toBe('/b/A%2BB')
    expect(addressOf('v1.2.board.jsonl')).toBe('/b/v1.2')
  })

  it('B1, point 1: addressOf and placeOf undo each other across special characters, case, scripts, emoji, and trailing numbers', () => {
    const files = [
      'Moodboard.board.jsonl',
      'Tour posters.board.jsonl',
      'Why?.board.jsonl',
      'Track #1.board.jsonl',
      '100% pure.board.jsonl',
      'Type & colour.board.jsonl',
      'A+B.board.jsonl',
      'v1.2.board.jsonl',
      'MyBoard.board.jsonl',
      'myboard.board.jsonl',
      'Café références.board.jsonl',
      'ジャケット案.board.jsonl',
      '앨범 참고.board.jsonl',
      '🎨 Mood.board.jsonl',
      'Moodboard 2.board.jsonl',
      'Album rev 2.board.jsonl',
    ]

    for (const file of files) {
      const addr = addressOf(file)
      expect(addr.startsWith('/b/'), `${file} -> ${addr}`).toBe(true)
      expect(addr.endsWith('.board.jsonl'), `${file} -> ${addr} must omit .board.jsonl`).toBe(false)
      expect(placeOf(addr), `round-trip for ${file}`).toEqual({ kind: 'board', file })
    }
  })

  it('point 1: placeOf recognises /, /boards, /new, and /b/<name>', () => {
    expect(placeOf('/')).toEqual({ kind: 'root' })
    expect(placeOf('/boards')).toEqual({ kind: 'list' })
    expect(placeOf('/new')).toEqual({ kind: 'new' })
    expect(placeOf('/b/Moodboard')).toEqual({ kind: 'board', file: 'Moodboard.board.jsonl' })
    expect(placeOf('/b/Tour%20posters')).toEqual({ kind: 'board', file: 'Tour posters.board.jsonl' })
    expect(placeOf('/b/v1.2')).toEqual({ kind: 'board', file: 'v1.2.board.jsonl' })
  })

  it('point 1: placeOf returns unknown for malformed, trailing-slash, wrong-case, multi-segment, undecodable, and unrelated paths', () => {
    const unknownPaths = [
      '/b',
      '/b/',
      '/b/a/b',
      '/boards/',
      '/new/',
      '/Boards',
      '/x',
      '/b/%E0%A4%A',
      '/index.html',
    ]

    for (const pathname of unknownPaths) {
      expect(placeOf(pathname), `expected unknown for ${pathname}`).toEqual({ kind: 'unknown' })
    }
  })
})

// =================================================================================================
// 2. landing (B2, B40, point 1)
// =================================================================================================

describe('point 1, B2: landing', () => {
  const moodboard = okRow('Moodboard.board.jsonl', 'id-moodboard', 'Moodboard', T0 - 10_000)
  const sleeves = okRow('Sleeves.board.jsonl', 'id-sleeves', 'Sleeves', T0)

  it('B2 (table row 1): lands on the board whose id matches lastId', () => {
    expect(landing([moodboard, sleeves], 'id-sleeves')).toEqual({
      kind: 'board',
      file: 'Sleeves.board.jsonl',
    })
  })

  it('B2, B3: follows a renamed board by id to its current file name', () => {
    const renamed = okRow('Album rev 2.board.jsonl', 'id-moodboard', 'Album: rev 2?', T0 + 10_000)
    expect(landing([renamed, sleeves], 'id-moodboard')).toEqual({
      kind: 'board',
      file: 'Album rev 2.board.jsonl',
    })
  })

  it('B2 (table row 2): lands on the list when there are boards and no lastId', () => {
    expect(landing([moodboard, sleeves], null)).toEqual({ kind: 'list' })
  })

  it('B2 (table row 3): lands on the list when lastId is no longer among the listed rows (deleted)', () => {
    expect(landing([moodboard, sleeves], 'id-deleted')).toEqual({ kind: 'list' })
  })

  it('B2 (table row 4): lands on /new when the folder has no rows', () => {
    expect(landing([], null)).toEqual({ kind: 'new' })
    expect(landing([], 'id-deleted')).toEqual({ kind: 'new' })
    expect(landing([], '')).toEqual({ kind: 'new' })
  })

  it('B2, point 1: an unreadable/newer/busy row has id null, so neither a real lastId nor null matches it', () => {
    const broken = nonOkRow('Broken.board.jsonl', 'unreadable', T0)
    const newer = nonOkRow('Future.board.jsonl', 'newer', T0 - 5_000)
    const busy = nonOkRow('Held.board.jsonl', 'busy', T0 - 10_000)

    // The last id belonged to a board that can no longer be read (its row now has id: null).
    expect(landing([broken, moodboard], 'id-broken')).toEqual({ kind: 'list' })
    // Even when every row in the folder has id: null, null lastId must NOT match row.id === null.
    expect(landing([broken, newer, busy], null)).toEqual({ kind: 'list' })
    // A folder holding only an unreadable row still has a row, so it opens the list (not /new).
    expect(landing([broken], 'id-broken')).toEqual({ kind: 'list' })
  })

  it('B2, point 1: rows present with an empty-string lastId land on the list', () => {
    expect(landing([moodboard, sleeves], '')).toEqual({ kind: 'list' })
    expect(landing([nonOkRow('Broken.board.jsonl', 'unreadable')], '')).toEqual({ kind: 'list' })
  })
})

// =================================================================================================
// 3. whenChanged and dayOf (B8, point 1)
// =================================================================================================

describe('point 1, B8: whenChanged and dayOf', () => {
  it('B8, point 1: formats times today as 24-hour "today HH:MM" and dayOf as "today"', () => {
    const now = localTime(2026, 11, 7, 16, 30) // 7 Dec 2026 16:30 local

    expect(whenChanged(localTime(2026, 11, 7, 0, 0), now)).toBe('today 00:00')
    expect(whenChanged(localTime(2026, 11, 7, 9, 5), now)).toBe('today 09:05')
    expect(whenChanged(localTime(2026, 11, 7, 14, 2), now)).toBe('today 14:02')
    expect(whenChanged(localTime(2026, 11, 7, 23, 59), now)).toBe('today 23:59')

    expect(dayOf(localTime(2026, 11, 7, 0, 0), now)).toBe('today')
    expect(dayOf(localTime(2026, 11, 7, 9, 5), now)).toBe('today')
    expect(dayOf(localTime(2026, 11, 7, 14, 2), now)).toBe('today')
    expect(dayOf(localTime(2026, 11, 7, 23, 59), now)).toBe('today')
  })

  it('B8, point 1: yesterday at 23:59 is "6 Dec", not "today", even two minutes before now', () => {
    const now = localTime(2026, 11, 7, 0, 1) // 7 Dec 2026 00:01 local
    const yesterday = localTime(2026, 11, 6, 23, 59) // 6 Dec 2026 23:59 local

    expect(whenChanged(yesterday, now)).toBe('6 Dec')
    expect(dayOf(yesterday, now)).toBe('6 Dec')
  })

  it('B8, point 1: a time later than now on the same calendar day still shows "today HH:MM" and "today"', () => {
    const now = localTime(2026, 11, 7, 8, 15)
    const laterToday = localTime(2026, 11, 7, 19, 4)

    expect(whenChanged(laterToday, now)).toBe('today 19:04')
    expect(dayOf(laterToday, now)).toBe('today')
  })

  it('B8, point 1: first and last day of the same year omit the year', () => {
    const midYear = localTime(2026, 5, 15, 12, 0) // 15 Jun 2026
    const jan1 = localTime(2026, 0, 1, 0, 0)
    const dec31 = localTime(2026, 11, 31, 23, 59)

    expect(whenChanged(jan1, midYear)).toBe('1 Jan')
    expect(dayOf(jan1, midYear)).toBe('1 Jan')
    expect(whenChanged(dec31, midYear)).toBe('31 Dec')
    expect(dayOf(dec31, midYear)).toBe('31 Dec')

    // On Jan 1 itself and Dec 31 itself, those days are today.
    expect(whenChanged(jan1, localTime(2026, 0, 1, 8, 5))).toBe('today 00:00')
    expect(dayOf(jan1, localTime(2026, 0, 1, 8, 5))).toBe('today')
    expect(whenChanged(dec31, localTime(2026, 11, 31, 10, 0))).toBe('today 23:59')
    expect(dayOf(dec31, localTime(2026, 11, 31, 10, 0))).toBe('today')
  })

  it('B8, point 1: 31 December of last year seen on 1 January includes the year, as does any other year', () => {
    const jan1Next = localTime(2027, 0, 1, 0, 1) // 1 Jan 2027 00:01
    const dec31Prev = localTime(2026, 11, 31, 23, 59) // 31 Dec 2026 23:59

    expect(whenChanged(dec31Prev, jan1Next)).toBe('31 Dec 2026')
    expect(dayOf(dec31Prev, jan1Next)).toBe('31 Dec 2026')

    const now2026 = localTime(2026, 11, 7, 12, 0)
    expect(whenChanged(localTime(2025, 11, 3, 14, 2), now2026)).toBe('3 Dec 2025')
    expect(dayOf(localTime(2025, 11, 3, 14, 2), now2026)).toBe('3 Dec 2025')
  })

  it('B8, point 1: formats every month with its exact three-letter name', () => {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const
    // Pick day 20 of December as `now` so day 3 of every month is a different day in the same year.
    const now = localTime(2026, 11, 20, 12, 0)

    for (const [monthIndex, monthName] of months.entries()) {
      const at = localTime(2026, monthIndex, 3, 11, 30)
      expect(whenChanged(at, now), `whenChanged for ${monthName}`).toBe(`3 ${monthName}`)
      expect(dayOf(at, now), `dayOf for ${monthName}`).toBe(`3 ${monthName}`)
    }
  })
})

// =================================================================================================
// 4. showsFile (B9, point 1)
// =================================================================================================

describe('point 1, B9: showsFile', () => {
  // Accept Set<string>, ReadonlySet<string>, or string[] without duplicates.
  const listed = (rows: readonly BoardRow[]): string[] => [...showsFile(rows)].sort()

  it('B9, point 1: returns empty when there are no boards or no shared titles', () => {
    expect(listed([])).toEqual([])
    expect(listed([okRow('Moodboard.board.jsonl', 'id-1', 'Moodboard')])).toEqual([])
    expect(
      listed([
        okRow('Moodboard.board.jsonl', 'id-1', 'Moodboard'),
        okRow('Sleeves.board.jsonl', 'id-2', 'Sleeves'),
        okRow('Tour posters.board.jsonl', 'id-3', 'Tour posters'),
      ]),
    ).toEqual([])
  })

  it('B9, point 1: names both files when two rows share a title, and leaves unique rows out', () => {
    const rows = [
      okRow('Moodboard.board.jsonl', 'id-1', 'Moodboard'),
      okRow('Moodboard 2.board.jsonl', 'id-2', 'Moodboard'),
      okRow('Sleeves.board.jsonl', 'id-3', 'Sleeves'),
    ]
    expect(listed(rows)).toEqual(['Moodboard 2.board.jsonl', 'Moodboard.board.jsonl'])
  })

  it('B9, point 1: names all three files when three rows share a title', () => {
    const rows = [
      okRow('Moodboard.board.jsonl', 'id-1', 'Moodboard'),
      okRow('Moodboard 2.board.jsonl', 'id-2', 'Moodboard'),
      okRow('Moodboard 3.board.jsonl', 'id-3', 'Moodboard'),
      okRow('Sleeves.board.jsonl', 'id-4', 'Sleeves'),
    ]
    expect(listed(rows)).toEqual(['Moodboard 2.board.jsonl', 'Moodboard 3.board.jsonl', 'Moodboard.board.jsonl'])
  })

  it('B9, point 1: titles differing only in capitals or a trailing space do not share', () => {
    const rows = [
      okRow('Moodboard.board.jsonl', 'id-1', 'Moodboard'),
      okRow('moodboard.board.jsonl', 'id-2', 'moodboard'),
      okRow('Moodboard space.board.jsonl', 'id-3', 'Moodboard '),
      okRow('Leading space.board.jsonl', 'id-4', ' Moodboard'),
    ]
    expect(listed(rows)).toEqual([])
  })

  it('B9, B10, point 1: rows that cannot be read (title null) are never named, even when several exist', () => {
    const rows = [
      nonOkRow('Broken 1.board.jsonl', 'unreadable'),
      nonOkRow('Broken 2.board.jsonl', 'unreadable'),
      nonOkRow('Future.board.jsonl', 'newer'),
      nonOkRow('Held.board.jsonl', 'busy'),
      okRow('Moodboard.board.jsonl', 'id-1', 'Moodboard'),
    ]
    expect(listed(rows)).toEqual([])
  })
})

// =================================================================================================
// 5. rowActions (Slice 3c-2: B10, point 1)
// =================================================================================================

describe('3c-2 point 1, B10: rowActions', () => {
  it('B10, point 1: an ok board offers rename, duplicate, and delete in that exact order', () => {
    expect(rowActions('ok')).toEqual(['rename', 'duplicate', 'delete'])
  })

  it('B10, point 1: a busy board offers duplicate and delete in that exact order, and not rename', () => {
    expect(rowActions('busy')).toEqual(['duplicate', 'delete'])
  })

  it('B10, point 1: an unreadable board offers delete only', () => {
    expect(rowActions('unreadable')).toEqual(['delete'])
  })

  it('B10, point 1: a newer board offers no actions', () => {
    expect(rowActions('newer')).toEqual([])
  })

  it('B10, point 1: every BoardRow state maps to its exact ordered action list', () => {
    const expected: Record<BoardRow['state'], readonly string[]> = {
      ok: ['rename', 'duplicate', 'delete'],
      busy: ['duplicate', 'delete'],
      unreadable: ['delete'],
      newer: [],
    }
    for (const state of ['ok', 'busy', 'unreadable', 'newer'] as const satisfies readonly BoardRow['state'][]) {
      expect(rowActions(state), `rowActions(${state})`).toEqual(expected[state])
    }
  })
})
