/**
 * Slice 2d ("The first copy"), rule 33a and point 8: reading the copied mark (`yuriful.copied.v1`)
 * from browser local storage (`src/persistence/firstCopy.ts`).
 */
import { describe, expect, it } from 'vitest'
import { COPIED_MARK_KEY, readCopiedMark } from './firstCopy.ts'
import type { CopiedMark } from './firstCopy.ts'

function storageWith(entries: Record<string, string>): Pick<Storage, 'getItem'> {
  const map = new Map<string, string>(Object.entries(entries))
  return {
    getItem: (key: string) => map.get(key) ?? null,
  }
}

describe('readCopiedMark (rule 33a, point 8)', () => {
  it('uses the documented storage key yuriful.copied.v1', () => {
    expect(COPIED_MARK_KEY).toBe('yuriful.copied.v1')
  })

  it('returns the folder name and timestamp for a valid mark', () => {
    const raw = JSON.stringify({ folder: 'Studio Vault', at: 1_700_000_000_000 })
    const mark: CopiedMark | null = readCopiedMark(storageWith({ [COPIED_MARK_KEY]: raw, other: 'ignored' }))
    expect(mark).toEqual({ folder: 'Studio Vault', at: 1_700_000_000_000 })
  })

  it('preserves spaces and non-ASCII characters in the folder name', () => {
    const raw = JSON.stringify({ folder: 'ジャケット案 2026', at: 1_733_250_000_123 })
    expect(readCopiedMark(storageWith({ [COPIED_MARK_KEY]: raw }))).toEqual({
      folder: 'ジャケット案 2026',
      at: 1_733_250_000_123,
    })
  })

  it('returns null when the mark is absent', () => {
    expect(readCopiedMark(storageWith({}))).toBeNull()
    expect(readCopiedMark(storageWith({ 'yuriful.copied.v2': JSON.stringify({ folder: 'Other', at: 1 }) }))).toBeNull()
  })

  it('returns null when the stored value is not valid JSON', () => {
    for (const raw of ['not json', '', '   ', '{folder:"Studio"}', '{"folder":"Studio"']) {
      expect(readCopiedMark(storageWith({ [COPIED_MARK_KEY]: raw })), raw).toBeNull()
    }
  })

  it('returns null when the stored JSON is not an object', () => {
    for (const raw of ['null', '42', '"Studio"', 'true', 'false', '["Studio",1700000000000]']) {
      expect(readCopiedMark(storageWith({ [COPIED_MARK_KEY]: raw })), raw).toBeNull()
    }
  })

  it('returns null when folder is missing, empty, or not a string', () => {
    const invalid: unknown[] = [
      {},
      { at: 1_700_000_000_000 },
      { folder: '', at: 1_700_000_000_000 },
      { folder: 123, at: 1_700_000_000_000 },
      { folder: null, at: 1_700_000_000_000 },
      { folder: true, at: 1_700_000_000_000 },
      { folder: { name: 'Studio' }, at: 1_700_000_000_000 },
      { folder: ['Studio'], at: 1_700_000_000_000 },
    ]
    for (const value of invalid) {
      const raw = JSON.stringify(value)
      expect(readCopiedMark(storageWith({ [COPIED_MARK_KEY]: raw })), raw).toBeNull()
    }
  })

  it('returns null when at is missing or not a number', () => {
    const invalid: unknown[] = [
      { folder: 'Studio' },
      { folder: 'Studio', at: '1700000000000' },
      { folder: 'Studio', at: null },
      { folder: 'Studio', at: true },
      { folder: 'Studio', at: {} },
      { folder: 'Studio', at: [1_700_000_000_000] },
    ]
    for (const value of invalid) {
      const raw = JSON.stringify(value)
      expect(readCopiedMark(storageWith({ [COPIED_MARK_KEY]: raw })), raw).toBeNull()
    }
  })

  it('returns null without throwing when storage cannot be read', () => {
    const throwing: Pick<Storage, 'getItem'> = {
      getItem: () => {
        throw new Error('Storage access denied')
      },
    }
    expect(readCopiedMark(throwing)).toBeNull()
  })
})
