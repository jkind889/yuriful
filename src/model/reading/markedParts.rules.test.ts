/**
 * Rules for `markedParts(line, terms)` (agent canvas Slice 4 step 4e:
 * docs/agent-canvas-slice-4-plan.md, "Settled before the tests of 4e were written" point 7 and
 * "For the tests").
 *
 * Pure: no disk, no browser. Every case checks the invariants on the returned parts:
 *   - joining `part.text` reproduces `line` verbatim;
 *   - no part has an empty `text`;
 *   - no two neighbouring parts have the same `marked` value.
 */
import { describe, expect, it } from 'vitest'
import { findIn, markedParts, parseQuery } from './find.ts'
import { asGivenOrder, makeDoc, makeText } from './reading.testkit.ts'

type MarkedPart = { text: string; marked: boolean }

const NO_IMAGES = new Map<string, string | null>()
const ALWAYS_AS_GIVEN = () => asGivenOrder

function checkMarkedParts(line: string, terms: readonly string[]): MarkedPart[] {
  const parts = markedParts(line, terms)
  expect(parts.map((p) => p.text).join(''), `joined parts for ${JSON.stringify(line)}`).toBe(line)
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!
    expect(part.text.length, `non-empty part ${i} in ${JSON.stringify(line)}`).toBeGreaterThan(0)
    if (i > 0) {
      expect(part.marked, `adjacent parts ${i - 1} and ${i} must alternate in ${JSON.stringify(line)}`).not.toBe(parts[i - 1]!.marked)
    }
  }
  return parts
}

describe('point 7: markedParts', () => {
  it('point 7: returns [] for an empty line and one unmarked part when given no terms', () => {
    expect(checkMarkedParts('', [])).toEqual([])
    expect(checkMarkedParts('', parseQuery('grain'))).toEqual([])
    expect(checkMarkedParts('', parseQuery('warm grain'))).toEqual([])

    const line = 'The second pressing has a warm, heavy grain.'
    expect(checkMarkedParts(line, [])).toEqual([{ text: line, marked: false }])
    expect(checkMarkedParts(line, parseQuery(''))).toEqual([{ text: line, marked: false }])
    expect(checkMarkedParts(line, parseQuery('   '))).toEqual([{ text: line, marked: false }])
    expect(checkMarkedParts(line, parseQuery('""'))).toEqual([{ text: line, marked: false }])
    expect(checkMarkedParts(line, parseQuery('\u201C\u201D'))).toEqual([{ text: line, marked: false }])
  })

  it('point 7: marks one term in the middle, at the start, at the end, across the whole line, and leaves non-matching lines unmarked', () => {
    expect(checkMarkedParts('heavy grain flattens the scan', parseQuery('grain'))).toEqual([
      { text: 'heavy ', marked: false },
      { text: 'grain', marked: true },
      { text: ' flattens the scan', marked: false },
    ])

    expect(checkMarkedParts('grain direction matters', parseQuery('grain'))).toEqual([
      { text: 'grain', marked: true },
      { text: ' direction matters', marked: false },
    ])

    expect(checkMarkedParts('warm light, visible grain', parseQuery('grain'))).toEqual([
      { text: 'warm light, visible ', marked: false },
      { text: 'grain', marked: true },
    ])

    expect(checkMarkedParts('grain', parseQuery('grain'))).toEqual([
      { text: 'grain', marked: true },
    ])

    expect(checkMarkedParts('matte uncoated paper stock', parseQuery('grain'))).toEqual([
      { text: 'matte uncoated paper stock', marked: false },
    ])

    // Substring match inside a longer word, matching findIn ("sleeve" finds "sleeves").
    expect(checkMarkedParts('Autumn sleeves on matte stock', parseQuery('sleeve'))).toEqual([
      { text: 'Autumn ', marked: false },
      { text: 'sleeve', marked: true },
      { text: 's on matte stock', marked: false },
    ])
  })

  it('point 7: marks a term that appears multiple times, merging overlapping occurrences of the same term', () => {
    expect(checkMarkedParts('the promoter asked for the print run at the studio', parseQuery('the'))).toEqual([
      { text: 'the', marked: true },
      { text: ' promoter asked for ', marked: false },
      { text: 'the', marked: true },
      { text: ' print run at ', marked: false },
      { text: 'the', marked: true },
      { text: ' studio', marked: false },
    ])

    // Self-overlapping matches ("aba" at 0..3 and 2..5 in "ababa"; "aa" in "aaa") become one marked part.
    expect(checkMarkedParts('x ababa y', parseQuery('aba'))).toEqual([
      { text: 'x ', marked: false },
      { text: 'ababa', marked: true },
      { text: ' y', marked: false },
    ])
    expect(checkMarkedParts('aaa', parseQuery('aa'))).toEqual([
      { text: 'aaa', marked: true },
    ])
  })

  it('point 7: marks several terms in any order', () => {
    const terms = parseQuery('grain warm')
    expect(checkMarkedParts('The second pressing has a warm, heavy grain that the scan flattens.', terms)).toEqual([
      { text: 'The second pressing has a ', marked: false },
      { text: 'warm', marked: true },
      { text: ', heavy ', marked: false },
      { text: 'grain', marked: true },
      { text: ' that the scan flattens.', marked: false },
    ])

    expect(checkMarkedParts('Ask the printer about grain direction; warm white stock.', terms)).toEqual([
      { text: 'Ask the printer about ', marked: false },
      { text: 'grain', marked: true },
      { text: ' direction; ', marked: false },
      { text: 'warm', marked: true },
      { text: ' white stock.', marked: false },
    ])
  })

  it('point 7: merges overlapping and touching terms into a single marked part', () => {
    // Touching: "warm" [0,4) and "grain" [4,9) -> one marked part "warmgrain".
    expect(checkMarkedParts('warmgrain test', parseQuery('warm grain'))).toEqual([
      { text: 'warmgrain', marked: true },
      { text: ' test', marked: false },
    ])

    // Overlapping: "grain" [4,9) and "rainy" [5,10) -> one marked part "grainy".
    expect(checkMarkedParts('the grainy print', parseQuery('grain rainy'))).toEqual([
      { text: 'the ', marked: false },
      { text: 'grainy', marked: true },
      { text: ' print', marked: false },
    ])

    // Contained term: "sleeves" contains "eve" and "sleeve" -> one marked part "sleeves".
    expect(checkMarkedParts('matte sleeves here', parseQuery('eve sleeves sleeve'))).toEqual([
      { text: 'matte ', marked: false },
      { text: 'sleeves', marked: true },
      { text: ' here', marked: false },
    ])

    // Chain of overlapping and touching matches -> one marked part across all three.
    expect(checkMarkedParts('x abcdefgh y', parseQuery('abc cde fgh'))).toEqual([
      { text: 'x ', marked: false },
      { text: 'abcdefgh', marked: true },
      { text: ' y', marked: false },
    ])
  })

  it('point 7: matches case-insensitively and preserves the line’s original case', () => {
    expect(checkMarkedParts('Warm light, visible GRAIN and GrAiN', parseQuery('WARM grain'))).toEqual([
      { text: 'Warm', marked: true },
      { text: ' light, visible ', marked: false },
      { text: 'GRAIN', marked: true },
      { text: ' and ', marked: false },
      { text: 'GrAiN', marked: true },
    ])
  })

  it('point 7: marks a quoted phrase term with spaces as one span and ignores separate words', () => {
    const terms = parseQuery('"warm grain"')
    expect(terms).toEqual(['warm grain'])

    expect(checkMarkedParts('Warm light vs Warm Grain studies and grain alone', terms)).toEqual([
      { text: 'Warm light vs ', marked: false },
      { text: 'Warm Grain', marked: true },
      { text: ' studies and grain alone', marked: false },
    ])

    // Quoted phrase combined with an unquoted term.
    expect(checkMarkedParts('Warm Grain on matte stock', parseQuery('"warm grain" matte'))).toEqual([
      { text: 'Warm Grain', marked: true },
      { text: ' on ', marked: false },
      { text: 'matte', marked: true },
      { text: ' stock', marked: false },
    ])
  })

  it('point 7: treats regex metacharacters in terms as literal text', () => {
    const cases: Array<[line: string, query: string, expected: MarkedPart[]]> = [
      [
        'price $100.00 (rev 2?) not $100X00',
        '$100.00',
        [
          { text: 'price ', marked: false },
          { text: '$100.00', marked: true },
          { text: ' (rev 2?) not $100X00', marked: false },
        ],
      ],
      [
        'use a+b and [draft] with c:\\temp and *bold* ^anchor | pipe',
        'a+b [draft] *bold* ^anchor',
        [
          { text: 'use ', marked: false },
          { text: 'a+b', marked: true },
          { text: ' and ', marked: false },
          { text: '[draft]', marked: true },
          { text: ' with c:\\temp and ', marked: false },
          { text: '*bold*', marked: true },
          { text: ' ', marked: false },
          { text: '^anchor', marked: true },
          { text: ' | pipe', marked: false },
        ],
      ],
      [
        'path c:\\temp\\file and regex .*',
        'c:\\temp .*',
        [
          { text: 'path ', marked: false },
          { text: 'c:\\temp', marked: true },
          { text: '\\file and regex ', marked: false },
          { text: '.*', marked: true },
        ],
      ],
    ]

    for (const [line, query, expected] of cases) {
      expect(checkMarkedParts(line, parseQuery(query)), query).toEqual(expected)
    }
  })

  it('point 7: compares accented and non-English letters the same way findIn does', () => {
    const line = 'Échos du Café, Überblick, Обложки и Crème brûlée'
    const doc = makeDoc({ title: 'Accents', objects: [makeText('t1', line)] })
    const boards = [{ file: 'Accents.board.jsonl', id: 'board-accents', changed: 1_000, doc, imageFiles: NO_IMAGES }]

    // Matching accented / non-English terms in another case: findIn finds them and markedParts marks them.
    for (const [query, expectedMarked] of [
      ['CAFÉ', ['Café']],
      ['échos', ['Échos']],
      ['ÜBER', ['Über']],
      ['обложки', ['Обложки']],
      ['"crème brûlée"', ['Crème brûlée']],
    ] as const) {
      const found = findIn(boards, query, { orderOf: ALWAYS_AS_GIVEN })
      expect(found.hits, `findIn(${query})`).toHaveLength(1)
      const parts = checkMarkedParts(found.hits[0]!.line, parseQuery(query))
      expect(parts.filter((p) => p.marked).map((p) => p.text), `marked for ${query}`).toEqual([...expectedMarked])
    }

    // Unaccented "cafe" does NOT match accented "Café" in findIn, so markedParts marks nothing either.
    expect(findIn(boards, 'cafe', { orderOf: ALWAYS_AS_GIVEN }).hits).toEqual([])
    expect(checkMarkedParts(line, parseQuery('cafe'))).toEqual([{ text: line, marked: false }])
  })

  it('point 7: handles duplicate terms and multi-code-unit characters without breaking invariants', () => {
    expect(checkMarkedParts('Warm grain and grain', parseQuery('grain grain'))).toEqual([
      { text: 'Warm ', marked: false },
      { text: 'grain', marked: true },
      { text: ' and ', marked: false },
      { text: 'grain', marked: true },
    ])

    expect(checkMarkedParts('🎵 Warm grain 💿', parseQuery('warm grain'))).toEqual([
      { text: '🎵 ', marked: false },
      { text: 'Warm', marked: true },
      { text: ' ', marked: false },
      { text: 'grain', marked: true },
      { text: ' 💿', marked: false },
    ])
  })
})
