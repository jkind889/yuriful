import { describe, expect, it } from 'vitest'
import { createRng } from './opsRules.testkit.ts'
import {
  boardFileName, findImageFile, findImageFiles, imageFileName, imageIdPart, imageTypeOfFileName, pastedImageName,
} from './vaultNames.ts'

const FORBIDDEN_WIN_CHARS = /[<>:"/\\|?*]/
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
const RESERVED_SAMPLES = ['CON', 'PRN', 'AUX', 'NUL', 'COM1', 'COM9', 'LPT1', 'LPT9', 'con', 'Nul', 'Com3', 'lpt7'] as const
const SUPPORTED_IMAGE_TYPES = [
  'image/png',
  'image/apng',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/svg+xml',
  'image/bmp',
] as const

const idWithPrefix = (prefix8: string, tail = '0000-4000-8000-000000000000'): string => `${prefix8}-${tail}`

function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c <= 0x1f || c === 0x7f) return true
  }
  return false
}

function hasLoneSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = s.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      i++
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true
    }
  }
  return false
}

function assertSafeName(full: string, namePart: string, ext: string, ctx: string): void {
  expect(full.length, `${ctx}: non-empty output`).toBeGreaterThan(0)
  expect(namePart.length, `${ctx}: non-empty name part`).toBeGreaterThan(0)
  expect(FORBIDDEN_WIN_CHARS.test(full), `${ctx}: no Windows-forbidden chars in "${full}"`).toBe(false)
  expect(hasControlChar(full), `${ctx}: no control chars`).toBe(false)
  expect(/[. ]$/.test(full), `${ctx}: output does not end in dot or space`).toBe(false)
  expect(/[. ]$/.test(namePart), `${ctx}: name part does not end in dot or space`).toBe(false)

  // Settled: Windows reserved names are judged on the segment before the first dot as well.
  const withoutExt = ext && full.endsWith(ext) ? full.slice(0, -ext.length) : full
  const beforeFirstDot = full.split('.')[0] ?? ''
  expect(WINDOWS_RESERVED.test(full), `${ctx}: full name not reserved`).toBe(false)
  expect(WINDOWS_RESERVED.test(withoutExt), `${ctx}: name without extension not reserved`).toBe(false)
  expect(WINDOWS_RESERVED.test(namePart), `${ctx}: name part not reserved`).toBe(false)
  expect(WINDOWS_RESERVED.test(beforeFirstDot), `${ctx}: segment before first dot not reserved`).toBe(false)

  expect(full, `${ctx}: equals NFC form`).toBe(full.normalize('NFC'))

  // Settled: 60-character cap counts UTF-16 code units and never splits a two-unit character.
  expect(namePart.length, `${ctx}: name part <= 60 UTF-16 units`).toBeLessThanOrEqual(60)
  expect(hasLoneSurrogate(full), `${ctx}: no lone surrogate in output`).toBe(false)
  expect(hasLoneSurrogate(namePart), `${ctx}: no lone surrogate in name part`).toBe(false)
}

describe('rule 12: worked examples table 1 (named image files)', () => {
  it('row 1: hero-ref.png, dropped -> hero-ref-3f2a9c1e.png', () => {
    expect(imageFileName({ id: idWithPrefix('3f2a9c1e'), name: 'hero-ref.png', type: 'image/png' })).toBe('hero-ref-3f2a9c1e.png')
  })
  it('row 2: Screenshot 2026-11-30 141233.png -> Screenshot 2026-11-30 141233-51c09e7f.png', () => {
    expect(imageFileName({ id: idWithPrefix('51c09e7f'), name: 'Screenshot 2026-11-30 141233.png', type: 'image/png' })).toBe('Screenshot 2026-11-30 141233-51c09e7f.png')
  })
  it('row 3: IMG_2041.JPG -> IMG_2041-8b07d2aa.jpg', () => {
    expect(imageFileName({ id: idWithPrefix('8b07d2aa'), name: 'IMG_2041.JPG', type: 'image/jpeg' })).toBe('IMG_2041-8b07d2aa.jpg')
  })
  it('row 4: IMG_2041.JPG copied in a file browser and pasted -> IMG_2041-c05a18e2.jpg', () => {
    expect(imageFileName({ id: idWithPrefix('c05a18e2'), name: 'IMG_2041.JPG', type: 'image/jpeg' })).toBe('IMG_2041-c05a18e2.jpg')
  })
  it('row 5: the same hero-ref.png dropped a second time -> hero-ref-a71b3350.png', () => {
    const first = imageFileName({ id: idWithPrefix('3f2a9c1e'), name: 'hero-ref.png', type: 'image/png' })
    const second = imageFileName({ id: idWithPrefix('a71b3350'), name: 'hero-ref.png', type: 'image/png' })
    expect(second).toBe('hero-ref-a71b3350.png')
    expect(second).not.toBe(first)
  })
  it('row 6: moodboard: final?.png -> moodboard final-9c44e0b3.png', () => {
    expect(imageFileName({ id: idWithPrefix('9c44e0b3'), name: 'moodboard: final?.png', type: 'image/png' })).toBe('moodboard final-9c44e0b3.png')
  })
  it('row 7: ジャケット写真.webp -> ジャケット写真-e2f08a15.webp', () => {
    expect(imageFileName({ id: idWithPrefix('e2f08a15'), name: 'ジャケット写真.webp', type: 'image/webp' })).toBe('ジャケット写真-e2f08a15.webp')
  })
  it('row 8: cover.png that is really a JPEG -> cover-77d1c2f4.jpg', () => {
    expect(imageFileName({ id: idWithPrefix('77d1c2f4'), name: 'cover.png', type: 'image/jpeg' })).toBe('cover-77d1c2f4.jpg')
  })
  it('row 9: a name 180 characters long -> first 60 characters, then -4a90b6de.png', () => {
    const stem180 = 'abcdefghij'.repeat(18)
    expect(stem180).toHaveLength(180)
    expect(imageFileName({ id: idWithPrefix('4a90b6de'), name: `${stem180}.png`, type: 'image/png' })).toBe(`${stem180.slice(0, 60)}-4a90b6de.png`)
  })
  it('row 10: no usable name (empty, forbidden-only, or Windows-reserved CON) -> image-b3e7719a.png', () => {
    const id = idWithPrefix('b3e7719a')
    expect(imageFileName({ id, name: '', type: 'image/png' })).toBe('image-b3e7719a.png')
    expect(imageFileName({ id, name: '???:*.png', type: 'image/png' })).toBe('image-b3e7719a.png')
    expect(imageFileName({ id, name: 'CON.png', type: 'image/png' })).toBe('image-b3e7719a.png')
    expect(imageFileName({ id, name: 'con', type: 'image/png' })).toBe('image-b3e7719a.png')
  })
})

describe('rule 12a: worked examples table 2 (pasted images)', () => {
  it('row 1: screenshot onto "Moodboard", in no frame -> moodboard-0d4e6a12.png', () => {
    const base = pastedImageName('Moodboard', null)
    expect(base).toBe('moodboard')
    expect(imageFileName({ id: idWithPrefix('0d4e6a12'), name: base, type: 'image/png' })).toBe('moodboard-0d4e6a12.png')
  })
  it('row 2: a second screenshot in the same place -> moodboard-7be3f190.png', () => {
    const base = pastedImageName('Moodboard', null)
    expect(imageFileName({ id: idWithPrefix('7be3f190'), name: base, type: 'image/png' })).toBe('moodboard-7be3f190.png')
  })
  it('row 3: into the frame "Hero" on "Moodboard" -> moodboard-hero-51c09e7f.png', () => {
    const base = pastedImageName('Moodboard', 'Hero')
    expect(base).toBe('moodboard-hero')
    expect(imageFileName({ id: idWithPrefix('51c09e7f'), name: base, type: 'image/png' })).toBe('moodboard-hero-51c09e7f.png')
  })
  it('row 4: into the frame "Type & colour" on "Album review: Blonde" -> album-review-blonde-type-colour-9c44e0b3.png', () => {
    const base = pastedImageName('Album review: Blonde', 'Type & colour')
    expect(base).toBe('album-review-blonde-type-colour')
    expect(imageFileName({ id: idWithPrefix('9c44e0b3'), name: base, type: 'image/png' })).toBe('album-review-blonde-type-colour-9c44e0b3.png')
  })
  it('row 5: onto a board still called "Untitled board" -> untitled-board-e2f08a15.png', () => {
    const base = pastedImageName('Untitled board', null)
    expect(base).toBe('untitled-board')
    expect(imageFileName({ id: idWithPrefix('e2f08a15'), name: base, type: 'image/png' })).toBe('untitled-board-e2f08a15.png')
  })
  it('row 6: into a frame still called "Frame 3" on "Moodboard" -> moodboard-frame-3-77d1c2f4.png', () => {
    const base = pastedImageName('Moodboard', 'Frame 3')
    expect(base).toBe('moodboard-frame-3')
    expect(imageFileName({ id: idWithPrefix('77d1c2f4'), name: base, type: 'image/png' })).toBe('moodboard-frame-3-77d1c2f4.png')
  })
  it('row 7: onto the board "ジャケット案" -> ジャケット案-4a90b6de.png', () => {
    const base = pastedImageName('ジャケット案', null)
    expect(base).toBe('ジャケット案')
    expect(imageFileName({ id: idWithPrefix('4a90b6de'), name: base, type: 'image/png' })).toBe('ジャケット案-4a90b6de.png')
  })
  it('row 8: "Copy image" in a web browser, then pasted -> uses pastedImageName (same rule)', () => {
    const base = pastedImageName('Moodboard', 'Hero')
    expect(imageFileName({ id: idWithPrefix('11aa22bb'), name: base, type: 'image/png' })).toBe('moodboard-hero-11aa22bb.png')
  })
  it('row 9: frame renamed or image moved -> file keeps its given name and findImageFile still finds it', () => {
    const id = idWithPrefix('51c09e7f')
    const given = pastedImageName('Moodboard', 'Hero')
    const file = imageFileName({ id, name: given, type: 'image/png' })
    expect(pastedImageName('Moodboard', 'Renamed Frame')).toBe('moodboard-renamed-frame')
    expect(imageFileName({ id, name: given, type: 'image/png' })).toBe(file)
    expect(findImageFile(id, [file])).toBe(file)
  })
  it('row 10: board and frame names together pass 60 characters -> cut at 60, then the id', () => {
    const board = 'A'.repeat(35)
    const frame = 'B'.repeat(35)
    const expectedBase = `${'a'.repeat(35)}-${'b'.repeat(24)}`
    expect(expectedBase).toHaveLength(60)
    const base = pastedImageName(board, frame)
    expect(base).toBe(expectedBase)
    expect(imageFileName({ id: idWithPrefix('12345678'), name: base, type: 'image/png' })).toBe(`${expectedBase}-12345678.png`)
  })
})

describe('rule 11: worked examples table 3 (board file names) and collisions', () => {
  it('row 1: Moodboard -> Moodboard.board.jsonl', () => {
    expect(boardFileName('Moodboard', new Set())).toBe('Moodboard.board.jsonl')
  })
  it('row 2: Untitled board -> Untitled board.board.jsonl', () => {
    expect(boardFileName('Untitled board', new Set())).toBe('Untitled board.board.jsonl')
  })
  it('row 3: Album review: Blonde -> Album review Blonde.board.jsonl', () => {
    expect(boardFileName('Album review: Blonde', new Set())).toBe('Album review Blonde.board.jsonl')
  })
  it('row 4: title with only forbidden characters -> Board.board.jsonl', () => {
    expect(boardFileName('<>:"/\\|?*', new Set())).toBe('Board.board.jsonl')
  })
  it('row 5: name already taken in boards/ -> Moodboard 2.board.jsonl, then 3, ignoring case and Unicode form', () => {
    expect(boardFileName('Moodboard', new Set(['Moodboard.board.jsonl']))).toBe('Moodboard 2.board.jsonl')
    expect(boardFileName('Moodboard', new Set(['Moodboard.board.jsonl', 'Moodboard 2.board.jsonl']))).toBe('Moodboard 3.board.jsonl')
    expect(boardFileName('Moodboard', new Set(['MOODBOARD.board.jsonl']))).toBe('Moodboard 2.board.jsonl')
    expect(boardFileName('Moodboard', new Set(['MOODBOARD.board.jsonl', 'moodboard 2.BOARD.JSONL']))).toBe('Moodboard 3.board.jsonl')
    expect(boardFileName('Caf\u00e9', new Set(['Cafe\u0301.board.jsonl']))).toBe('Caf\u00e9 2.board.jsonl')
    expect(boardFileName('Cafe\u0301', new Set(['CAF\u00c9.board.jsonl']))).toBe('Caf\u00e9 2.board.jsonl')
  })
  it('rule B: treats board names that collide after NFC + upper/lower case folding as taken (Greek final sigma, Cyrillic, German sharp s)', () => {
    expect(boardFileName('οσ1', new Set(['ΟΣ1.board.jsonl']))).toBe('οσ1 2.board.jsonl')
    expect(boardFileName('οσ1', new Set(['ΟΣ1.board.jsonl', 'ος1 2.board.jsonl']))).toBe('οσ1 3.board.jsonl')
    expect(boardFileName('οσ', new Set(['ΟΣ.board.jsonl']))).toBe('οσ 2.board.jsonl')
    expect(boardFileName('ΟΣ', new Set(['οσ.board.jsonl']))).toBe('ΟΣ 2.board.jsonl')
    expect(boardFileName('эскиз', new Set(['ЭСКИЗ.board.jsonl']))).toBe('эскиз 2.board.jsonl')
    expect(boardFileName('straße', new Set(['STRASSE.board.jsonl']))).toBe('straße 2.board.jsonl')
  })
})

describe('rule 12 & rule C: imageTypeOfFileName round-trip over all eight types (including apng)', () => {
  it('maps every extension written by imageFileName back to its MIME type, and returns "" for non-images', () => {
    for (const type of SUPPORTED_IMAGE_TYPES) {
      const file = imageFileName({ id: idWithPrefix('3f2a9c1e'), name: 'sample.bin', type })
      expect(imageTypeOfFileName(file), type).toBe(type)
      expect(imageTypeOfFileName(file.toUpperCase()), `${type} uppercase`).toBe(type)
    }
    expect(imageTypeOfFileName('notes.txt')).toBe('')
    expect(imageTypeOfFileName('board.board.jsonl')).toBe('')
    expect(imageTypeOfFileName('no-extension')).toBe('')
    expect(imageTypeOfFileName('')).toBe('')
  })

  it('rule C: animated PNG keeps .apng extension and image/apng type', () => {
    const file = imageFileName({ id: idWithPrefix('3f2a9c1e'), name: 'motion.webp', type: 'image/apng' })
    expect(file).toBe('motion-3f2a9c1e.apng')
    expect(imageTypeOfFileName('motion-3f2a9c1e.apng')).toBe('image/apng')
    expect(imageTypeOfFileName('MOTION-3F2A9C1E.APNG')).toBe('image/apng')
  })
})

describe('rules 11, 12, 12a, 22f: safety properties over 500 seeded random names', () => {
  it('enforces Windows safety, NFC, 60-char cap, surrogate integrity, and determinism across 500 seeds', () => {
    const rng = createRng(777)
    const tokens = [
      'abc', 'XYZ', '0123', ' ', '   ', '...', '.', '-', '_', '&', '!', '?', ':', ';', '"', "'",
      '<', '>', '/', '\\', '|', '*',
      '\u0000', '\u0007', '\u0009', '\u000a', '\u000d', '\u001f', '\u007f',
      'Cafe\u0301', 'A\u0308', 'ジャケット', '写真', '무드보드', 'Эскиз', 'لوحة',
      '🎨', '🔥', '🎵', '✨',
      ...RESERVED_SAMPLES,
    ]

    const randomName = (seed: number): string => {
      if (seed === 0) return `${'a'.repeat(59)}🎨extra`
      if (seed === 1) return `${'🎨'.repeat(40)}tail`
      if (seed >= 2 && seed < 2 + RESERVED_SAMPLES.length) return RESERVED_SAMPLES[seed - 2]!
      if (seed >= 2 + RESERVED_SAMPLES.length && seed < 2 + RESERVED_SAMPLES.length * 2) {
        return `${RESERVED_SAMPLES[seed - 2 - RESERVED_SAMPLES.length]!}.extra`
      }
      const len = rng.int(0, 35)
      let out = ''
      for (let i = 0; i < len; i++) out += rng.pick(tokens)
      if (rng.chance(0.3)) out = `${rng.pick(['.', '..', ' ', ' . '])}${out}${rng.pick(['.', '..', ' ', ' . '])}`
      return out
    }

    const imgId = idWithPrefix('3f2a9c1e')
    for (let seed = 0; seed < 500; seed++) {
      const raw = randomName(seed)
      const rawFrame = seed % 2 === 0 ? null : randomName(seed + 500)
      const type = SUPPORTED_IMAGE_TYPES[seed % SUPPORTED_IMAGE_TYPES.length]!

      const img = imageFileName({ id: imgId, name: raw, type })
      expect(imageFileName({ id: imgId, name: raw, type }), `seed=${seed} image deterministic`).toBe(img)
      const ext = img.slice(img.lastIndexOf('.'))
      const suffix = `-3f2a9c1e${ext}`
      expect(img.endsWith(suffix), `seed=${seed} image suffix`).toBe(true)
      assertSafeName(img, img.slice(0, -suffix.length), ext, `seed=${seed} imageFileName`)

      const board = boardFileName(raw, new Set())
      expect(boardFileName(raw, new Set()), `seed=${seed} board deterministic`).toBe(board)
      expect(board.endsWith('.board.jsonl'), `seed=${seed} board extension`).toBe(true)
      assertSafeName(board, board.slice(0, -'.board.jsonl'.length), '.board.jsonl', `seed=${seed} boardFileName`)

      // Settled: reserved/empty names fall back to `image` wherever the file name is built.
      const pasted = pastedImageName(raw, rawFrame)
      expect(pastedImageName(raw, rawFrame), `seed=${seed} pasted deterministic`).toBe(pasted)
      expect(FORBIDDEN_WIN_CHARS.test(pasted), `seed=${seed} pasted no forbidden chars`).toBe(false)
      expect(hasControlChar(pasted), `seed=${seed} pasted no control chars`).toBe(false)
      expect(/[. ]$/.test(pasted), `seed=${seed} pasted does not end in dot or space`).toBe(false)
      expect(pasted, `seed=${seed} pasted equals NFC`).toBe(pasted.normalize('NFC'))
      expect(pasted.length, `seed=${seed} pasted <= 60 UTF-16 units`).toBeLessThanOrEqual(60)
      expect(hasLoneSurrogate(pasted), `seed=${seed} pasted no lone surrogate`).toBe(false)
      const pastedFile = imageFileName({ id: idWithPrefix('51c09e7f'), name: pasted, type: 'image/png' })
      expect(pastedFile.endsWith('-51c09e7f.png'), `seed=${seed} pasted file suffix`).toBe(true)
      assertSafeName(pastedFile, pastedFile.slice(0, -'-51c09e7f.png'.length), '.png', `seed=${seed} pasted->imageFileName`)
    }
  })
})

describe('rule 12: findImageFile matching, short ids, ambiguity, and disambiguation', () => {
  it('finds the file imageFileName created among a hundred others, and returns null when absent', () => {
    const entries = Array.from({ length: 101 }, (_, i) => {
      const hex = (0x10000000 + i * 0x01010101).toString(16).slice(0, 8)
      const id = idWithPrefix(hex)
      const name = i % 3 === 0 ? `my-cool-ref-${i}.png` : i % 3 === 1 ? `ジャケット ${i}.webp` : `IMG_${i}.JPG`
      const type = i % 3 === 0 ? 'image/png' : i % 3 === 1 ? 'image/webp' : 'image/jpeg'
      return { id, file: imageFileName({ id, name, type }) }
    })
    const files = entries.map((e) => e.file)

    for (const idx of [0, 1, 50, 99, 100]) {
      expect(findImageFile(entries[idx]!.id, files), `entry ${idx}`).toBe(entries[idx]!.file)
    }
    expect(findImageFile(idWithPrefix('deadbeef'), files)).toBeNull()
    expect(findImageFile(idWithPrefix('deadbeef'), [])).toBeNull()
  })

  it('matches an id shorter than eight characters only against a file with the exact same id part', () => {
    const fA1 = imageFileName({ id: 'a1', name: 'cover.png', type: 'image/png' })
    const fA10 = imageFileName({ id: 'a10', name: 'detail.png', type: 'image/png' })

    expect(findImageFile('a1', [fA10])).toBeNull()
    expect(findImageFile('a10', [fA1])).toBeNull()
    expect(findImageFile('a1', [fA1, fA10])).toBe(fA1)
    expect(findImageFile('a10', [fA1, fA10])).toBe(fA10)
    expect(findImageFile('a1000000-1111-4000-8000-000000000000', [fA1, fA10])).toBeNull()
  })

  it('returns null when two files share the same eight-character id part and nothing longer distinguishes them', () => {
    const ambiguous = ['cover-3f2a9c1e.png', 'detail-3f2a9c1e.jpg']
    expect(findImageFile(idWithPrefix('3f2a9c1e', 'aaaa-4000-8000-000000000001'), ambiguous)).toBeNull()
    expect(findImageFile(idWithPrefix('3f2a9c1e', 'bbbb-4000-8000-000000000002'), ambiguous)).toBeNull()
  })

  it('distinguishes an eight-character file from a twelve-character file that shares its first eight characters', () => {
    const eightFile = 'cover-3f2a9c1e.png'
    const twelveFile = 'detail-3f2a9c1eabcd.png'
    const idWithTwelve = '3f2a9c1eabcd99990000'
    const idWithEightOnly = '3f2a9c1e111122220000'

    expect(findImageFile(idWithTwelve, [eightFile, twelveFile])).toBe(twelveFile)
    expect(findImageFile(idWithEightOnly, [eightFile, twelveFile])).toBe(eightFile)
    expect(findImageFile(idWithTwelve, [twelveFile, eightFile])).toBe(twelveFile)
    expect(findImageFile(idWithEightOnly, [twelveFile, eightFile])).toBe(eightFile)
  })

  it('finds a file renamed to only -<id>.<ext> (name deleted, id part kept)', () => {
    expect(findImageFile(idWithPrefix('3f2a9c1e'), ['-3f2a9c1e.png'])).toBe('-3f2a9c1e.png')
  })

  it('never returns a file that has no id part', () => {
    const noIdFiles = ['cover.png', '3f2a9c1e.png', 'hero-.png', 'README.md', '.DS_Store', '']
    expect(findImageFile('3f2a9c1e', noIdFiles)).toBeNull()
    expect(findImageFile(idWithPrefix('3f2a9c1e'), noIdFiles)).toBeNull()
    expect(findImageFile('cover', ['cover.png'])).toBeNull()
    expect(findImageFile('hero', ['hero-.png'])).toBeNull()
  })
})

describe('rule 12 (settled): reduced ids (letters and digits only) and imageIdPart', () => {
  const reducedOf = (id: string): string => id.replace(/[^\p{L}\p{N}]/gu, '')

  it('rules 1 & 2: imageFileName strips non-alphanumeric chars before taking 8 (or writes all when shorter) and accepts explicit idPart', () => {
    expect(imageFileName({ id: '12-34-56-78-90-ab', name: 'photo.png', type: 'image/png' })).toBe('photo-12345678.png')
    expect(imageFileName({ id: 'a1-b2_c3.d4!e5', name: 'ref.png', type: 'image/png' })).toBe('ref-a1b2c3d4.png')
    expect(imageFileName({ id: 'o_m1abc_xyz12345', name: 'fallback.png', type: 'image/png' })).toBe('fallback-om1abcxy.png')
    expect(imageFileName({ id: 'ab_12-cd', name: 'short.png', type: 'image/png' })).toBe('short-ab12cd.png')
    expect(imageFileName({ id: 'a-1_b', name: 'tiny.png', type: 'image/png' })).toBe('tiny-a1b.png')
    expect(
      imageFileName({ id: '3f2a9c1e-bbbb-4000-8000-000000000002', name: 'detail.png', type: 'image/png' }, '3f2a9c1eb'),
    ).toBe('detail-3f2a9c1eb.png')
  })

  it('rule 3: findImageFile compares against the reduced id (longest >=8 prefix wins, ties give null, <8 matches exact reduced id)', () => {
    const idA = '3f2a9c1e-aaaa-4000-8000-000000000001'
    const idB = '3f2a9c1e-abbb-4000-8000-000000000002'
    const idC = '3f2a9c1e-cccc-4000-8000-000000000003'
    const files = ['cover-3f2a9c1e.png', 'mid-3f2a9c1ea.png', 'long-3f2a9c1eaaaa.png']

    for (const order of [files, [...files].reverse()]) {
      expect(findImageFile(idA, order)).toBe('long-3f2a9c1eaaaa.png')
      expect(findImageFile(idB, order)).toBe('mid-3f2a9c1ea.png')
      expect(findImageFile(idC, order)).toBe('cover-3f2a9c1e.png')
    }

    // Tie on the longest matching prefix returns null even when a shorter prefix also matches
    const tied = ['a-3f2a9c1eaaaa.png', 'b-3f2a9c1eaaaa.jpg', 'c-3f2a9c1e.png']
    expect(findImageFile(idA, tied)).toBeNull()

    // Non-alphanumeric chars before position 8 are stripped before prefix comparison
    expect(findImageFile('12-34-56-78-99', ['photo-12345678.png', 'photo-123456789.png'])).toBe('photo-123456789.png')

    // Shorter (< 8) id part matches only the exact whole reduced id
    expect(findImageFile('a-1-b', ['ref-a1b.png'])).toBe('ref-a1b.png')
    expect(findImageFile('a-1-b', ['ref-a1.png', 'ref-a1b2.png'])).toBeNull()
    expect(findImageFile('a1b2c3d4-e5f6', ['ref-a1b.png'])).toBeNull()
  })

  it('rule 4: imageIdPart disambiguates real UUIDs sharing their first eight chars without hyphens, in both file orders', () => {
    const first = '3f2a9c1e-aaaa-4000-8000-000000000001'
    const second = '3f2a9c1e-bbbb-4000-8000-000000000002'
    const firstFile = 'cover-3f2a9c1e.png'

    const part = imageIdPart(second, [firstFile], [first])
    expect(part).not.toBeNull()
    expect(part!.includes('-')).toBe(false)
    expect(part!.length).toBeGreaterThan(8)
    expect(reducedOf(second).startsWith(part!)).toBe(true)

    const secondFile = imageFileName({ id: second, name: 'detail.png', type: 'image/png' }, part!)
    for (const list of [[firstFile, secondFile], [secondFile, firstFile]]) {
      expect(findImageFile(first, list)).toBe(firstFile)
      expect(findImageFile(second, list)).toBe(secondFile)
    }

    // Two UUIDs sharing 31 of 32 hex chars: second must take all 32 so it does not steal first's file
    const almostSame = '3f2a9c1e-aaaa-4000-8000-000000000002'
    const part32 = imageIdPart(almostSame, [firstFile], [first])
    expect(part32).toBe(reducedOf(almostSame))
    const almostFile = imageFileName({ id: almostSame, name: 'twin.png', type: 'image/png' }, part32!)
    for (const list of [[firstFile, almostFile], [almostFile, firstFile]]) {
      expect(findImageFile(first, list)).toBe(firstFile)
      expect(findImageFile(almostSame, list)).toBe(almostFile)
    }

    // Orphaned file in assets/ (rule 13) whose id is not in otherIds still forces a longer id part
    const orphanPart = imageIdPart(second, ['orphan-3f2a9c1e.png'], [])
    expect(orphanPart).not.toBeNull()
    expect(orphanPart!.includes('-')).toBe(false)
    expect(orphanPart!.length).toBeGreaterThan(8)
    const afterOrphan = imageFileName({ id: second, name: 'new.png', type: 'image/png' }, orphanPart!)
    expect(findImageFile(second, ['orphan-3f2a9c1e.png', afterOrphan])).toBe(afterOrphan)
  })

  it('rule 5: sweep of 250 seeded UUIDs forced into 5 shared 8-char prefixes keeps every file unique and findable', () => {
    const rng = createRng(4242)
    const hexChars = '0123456789abcdef'
    const randHex = (n: number): string => Array.from({ length: n }, () => hexChars[rng.int(0, 15)]!).join('')
    const prefixes = ['3f2a9c1e', '51c09e7f', '8b07d2aa', '9c44e0b3', 'e2f08a15'] as const
    const deepSub = ['aaaa', 'aaab', 'bbbb'] as const
    const sampleNames = ['photo.png', 'Photo.png', 'hero-ref.jpg', 'ジャケット.webp'] as const
    const sampleTypes = ['image/png', 'image/png', 'image/jpeg', 'image/webp'] as const

    const files: string[] = []
    const storedIds: string[] = []
    const seenIds = new Set<string>()
    const seenLowerFiles = new Set<string>()

    for (let i = 0; i < 250; i++) {
      let id: string
      do {
        const p8 = prefixes[i % prefixes.length]!
        const g2 = i % 3 === 0 ? rng.pick(deepSub) : randHex(4)
        id = `${p8}-${g2}-4${randHex(3)}-8${randHex(3)}-${randHex(12)}`
      } while (seenIds.has(id))
      seenIds.add(id)

      const part = imageIdPart(id, files, storedIds)
      expect(part, `id ${i} (${id}): non-null idPart`).not.toBeNull()
      expect(part!.includes('-'), `id ${i}: idPart has no hyphen`).toBe(false)
      expect(reducedOf(id).startsWith(part!), `id ${i}: reduced id starts with idPart`).toBe(true)

      const name = sampleNames[i % sampleNames.length]!
      const type = sampleTypes[i % sampleTypes.length]!
      const file = imageFileName({ id, name, type }, part!)
      const lower = file.toLowerCase()
      expect(seenLowerFiles.has(lower), `id ${i}: case-insensitive unique filename (${file})`).toBe(false)
      seenLowerFiles.add(lower)
      files.push(file)
      storedIds.push(id)
    }

    const reversed = [...files].reverse()
    for (let i = 0; i < storedIds.length; i++) {
      expect(findImageFile(storedIds[i]!, files), `forward lookup ${i}`).toBe(files[i])
      expect(findImageFile(storedIds[i]!, reversed), `reverse lookup ${i}`).toBe(files[i])
    }
  })

  it('rule 6: imageIdPart returns null when ids cannot be told apart, and returns reduced self for <=8 chars with no rival', () => {
    const fA1 = imageFileName({ id: 'a1', name: 'cover.png', type: 'image/png' })
    expect(imageIdPart('a-1', [fA1], ['a1'])).toBeNull()

    const uuidHyphen = '3f2a9c1e-aaaa-4000-8000-000000000001'
    const uuidUnderscore = '3f2a9c1e_aaaa_4000_8000_000000000001'
    const fUuid = imageFileName({ id: uuidHyphen, name: 'cover.png', type: 'image/png' })
    expect(imageIdPart(uuidUnderscore, [fUuid], [uuidHyphen])).toBeNull()
    expect(imageIdPart('3f2a9c1e', [fUuid], [uuidHyphen])).toBeNull()

    expect(imageIdPart('a1', [], [])).toBe('a1')
    expect(imageIdPart('a-1_b', [], [])).toBe('a1b')
    expect(imageIdPart('1234-5678', [], [])).toBe('12345678')
    expect(imageIdPart('a1', ['other-b2.png'], ['b2'])).toBe('a1')
    expect(imageIdPart('a1', ['other-a10.png'], ['a10'])).toBe('a1')
  })

  it('settled reduced-id details: keeps any-script letters/digits, preserves case as written, and gives null for punctuation-only ids', () => {
    expect(imageIdPart('案-1_写真', [], [])).toBe('案1写真')
    const jpFile = imageFileName({ id: '案-1_写真', name: 'ref.png', type: 'image/png' })
    expect(jpFile).toBe('ref-案1写真.png')
    expect(findImageFile('案-1_写真', [jpFile])).toBe(jpFile)

    expect(imageIdPart('Ab-12_Cd', [], [])).toBe('Ab12Cd')
    const mixedCaseFile = imageFileName({ id: 'Ab-12_Cd', name: 'ref.png', type: 'image/png' })
    expect(mixedCaseFile).toBe('ref-Ab12Cd.png')
    expect(findImageFile('Ab-12_Cd', [mixedCaseFile])).toBe(mixedCaseFile)

    expect(imageIdPart('---', [], [])).toBeNull()
    expect(imageIdPart('___!', ['cover-3f2a9c1e.png'], [])).toBeNull()
    expect(findImageFile('---', ['cover-3f2a9c1e.png', 'cover-.png'])).toBeNull()
    expect(findImageFile('', ['cover-3f2a9c1e.png'])).toBeNull()
  })
})

describe('rule A: findImageFiles matches a board’s images all together', () => {
  const reducedOf = (id: string): string => id.replace(/[^\p{L}\p{N}]/gu, '')

  it('handles all three states of a colliding pair (both present, later missing, earlier missing) without affecting unrelated ids', () => {
    const id1 = '3f2a9c1e-6000-4000-8000-000000000000'
    const id2 = '3f2a9c1e-7000-4000-8000-000000000000'
    const idOther = '99aa88bb-1000-4000-8000-000000000000'

    const p1 = imageIdPart(id1, [], [])
    expect(p1).not.toBeNull()
    const cover = imageFileName({ id: id1, name: 'cover.png', type: 'image/png' }, p1!)
    const p2 = imageIdPart(id2, [cover], [id1])
    expect(p2).not.toBeNull()
    const detail = imageFileName({ id: id2, name: 'detail.png', type: 'image/png' }, p2!)
    const pOther = imageIdPart(idOther, [cover, detail], [id1, id2])
    expect(pOther).not.toBeNull()
    const other = imageFileName({ id: idOther, name: 'other.png', type: 'image/png' }, pOther!)

    // Both colliding files present
    for (const files of [[cover, detail, other], [other, detail, cover]]) {
      const m = findImageFiles([id1, id2, idOther], files)
      expect([...m.entries()]).toEqual([[id1, cover], [id2, detail], [idOther, other]])
    }

    // Later file (`detail`) missing -> both colliding ids map to null; unrelated id unaffected
    for (const files of [[cover, other], [other, cover]]) {
      const m = findImageFiles([id1, id2, idOther], files)
      expect([...m.entries()]).toEqual([[id1, null], [id2, null], [idOther, other]])
    }

    // Earlier file (`cover`) missing -> earlier id maps to null, later id maps to its own file
    for (const files of [[detail, other], [other, detail]]) {
      const m = findImageFiles([id1, id2, idOther], files)
      expect([...m.entries()]).toEqual([[id1, null], [id2, detail], [idOther, other]])
    }
  })

  it('three images sharing eight characters: missing one never withholds an unaffected sibling', () => {
    const id1 = '3f2a9c1e-6000-4000-8000-000000000000'
    const id2 = '3f2a9c1e-7000-4000-8000-000000000000'
    const id3 = '3f2a9c1e-8000-4000-8000-000000000000'

    const p1 = imageIdPart(id1, [], [])
    expect(p1).not.toBeNull()
    const f1 = imageFileName({ id: id1, name: 'first.png', type: 'image/png' }, p1!)
    const p2 = imageIdPart(id2, [f1], [id1])
    expect(p2).not.toBeNull()
    const f2 = imageFileName({ id: id2, name: 'second.png', type: 'image/png' }, p2!)
    const p3 = imageIdPart(id3, [f1, f2], [id1, id2])
    expect(p3).not.toBeNull()
    const f3 = imageFileName({ id: id3, name: 'third.png', type: 'image/png' }, p3!)

    // All three present -> each maps to its own file
    for (const files of [[f1, f2, f3], [f3, f2, f1]]) {
      expect([...findImageFiles([id1, id2, id3], files).entries()]).toEqual([
        [id1, f1],
        [id2, f2],
        [id3, f3],
      ])
    }

    // Second missing -> first and second null (both claim f1); third still maps to f3
    for (const files of [[f1, f3], [f3, f1]]) {
      expect([...findImageFiles([id1, id2, id3], files).entries()]).toEqual([
        [id1, null],
        [id2, null],
        [id3, f3],
      ])
    }

    // Third missing -> first and third null (both claim f1); second still maps to f2
    for (const files of [[f1, f2], [f2, f1]]) {
      expect([...findImageFiles([id1, id2, id3], files).entries()]).toEqual([
        [id1, null],
        [id2, f2],
        [id3, null],
      ])
    }

    // First missing -> first null; second and third keep their own files
    for (const files of [[f2, f3], [f3, f2]]) {
      expect([...findImageFiles([id1, id2, id3], files).entries()]).toEqual([
        [id1, null],
        [id2, f2],
        [id3, f3],
      ])
    }
  })

  it('preserves first-seen order, deduplicates repeated ids, accepts any Iterable, and nulls ties or same-reduced-id collisions', () => {
    const id1 = '3f2a9c1e-6000-4000-8000-000000000000'
    const id2 = '99aa88bb-1000-4000-8000-000000000000'
    const f1 = imageFileName({ id: id1, name: 'a.png', type: 'image/png' })
    const f2 = imageFileName({ id: id2, name: 'b.png', type: 'image/png' })

    const dedup = findImageFiles([id2, id1, id2, id1], [f1, f2])
    expect([...dedup.entries()]).toEqual([[id2, f2], [id1, f1]])

    function* genIds(): Iterable<string> {
      yield id1
      yield id2
      yield id1
    }
    expect([...findImageFiles(genIds(), [f2, f1]).entries()]).toEqual([[id1, f1], [id2, f2]])
    expect([...findImageFiles([], [f1, f2]).entries()]).toEqual([])
    expect([...findImageFiles([id1, id2], []).entries()]).toEqual([[id1, null], [id2, null]])

    // Two distinct ids that reduce to the same text share the same candidate -> both null
    const fA1 = imageFileName({ id: 'a1', name: 'ref.png', type: 'image/png' })
    expect([...findImageFiles(['a1', 'a-1', id2], [fA1, f2]).entries()]).toEqual([
      ['a1', null],
      ['a-1', null],
      [id2, f2],
    ])

    // Tie between two files for one id gives null without affecting others; punctuation-only id gives null
    const tiedFiles = ['x-3f2a9c1e.png', 'y-3f2a9c1e.jpg', f2]
    expect([...findImageFiles([id1, '---', id2], tiedFiles).entries()]).toEqual([
      [id1, null],
      ['---', null],
      [id2, f2],
    ])
  })

  it('sweep: under 40 seeded partial-file removals, no id ever maps to another id’s file, removed ids map to null, and unaffected prefixes keep their files', () => {
    const rng = createRng(9090)
    const hexChars = '0123456789abcdef'
    const randHex = (n: number): string => Array.from({ length: n }, () => hexChars[rng.int(0, 15)]!).join('')
    const prefixes = [
      '3f2a9c1e', '51c09e7f', '8b07d2aa', '9c44e0b3', 'e2f08a15',
      '11223344', '55667788', '99aabbcc', 'ddeeff00', '778899aa',
    ] as const
    const deepSub = ['aaaa', 'aaab', 'bbbb'] as const

    const storedIds: string[] = []
    const files: string[] = []
    const seenIds = new Set<string>()

    for (let i = 0; i < 120; i++) {
      let id: string
      do {
        const p8 = prefixes[i % prefixes.length]!
        const g2 = i % 3 === 0 ? rng.pick(deepSub) : randHex(4)
        id = `${p8}-${g2}-4${randHex(3)}-8${randHex(3)}-${randHex(12)}`
      } while (seenIds.has(id))
      seenIds.add(id)
      const part = imageIdPart(id, files, storedIds)
      expect(part, `setup id ${i}`).not.toBeNull()
      const file = imageFileName({ id, name: `img-${i}.png`, type: 'image/png' }, part!)
      files.push(file)
      storedIds.push(id)
    }

    const ownFile = new Map<string, string>(storedIds.map((id, i) => [id, files[i]!]))
    const prefixOf = (id: string): string => reducedOf(id).slice(0, 8)

    for (let trial = 0; trial < 40; trial++) {
      // Keep at least 2 prefixes untouched in every trial (except the final all-removed trial)
      const untouchedCount = trial === 39 ? 0 : rng.int(2, 4)
      const shuffledPrefixes = [...prefixes].sort(() => rng.next() - 0.5)
      const untouched = new Set<string>(shuffledPrefixes.slice(0, untouchedCount))
      const dropRate = trial === 39 ? 1 : 0.1 + rng.next() * 0.6

      const removedFiles = new Set<string>()
      const removedPrefixes = new Set<string>()
      for (let i = 0; i < storedIds.length; i++) {
        const p8 = prefixOf(storedIds[i]!)
        if (untouched.has(p8)) continue
        if (rng.chance(dropRate)) {
          removedFiles.add(files[i]!)
          removedPrefixes.add(p8)
        }
      }

      const remaining = files.filter((f) => !removedFiles.has(f))
      const forward = findImageFiles(storedIds, remaining)
      const reverse = findImageFiles(storedIds, [...remaining].reverse())
      expect([...forward.keys()], `trial ${trial}: key order`).toEqual(storedIds)
      expect([...reverse.entries()], `trial ${trial}: file order independence`).toEqual([...forward.entries()])

      for (const id of storedIds) {
        const got = forward.get(id)
        const mine = ownFile.get(id)!
        expect(got === null || got === mine, `trial ${trial} id=${id}: never maps to another id's file (got ${String(got)}, mine ${mine})`).toBe(true)
        if (removedFiles.has(mine)) {
          expect(got, `trial ${trial} id=${id}: removed file maps to null`).toBeNull()
        } else if (!removedPrefixes.has(prefixOf(id))) {
          expect(got, `trial ${trial} id=${id}: prefix with no removals keeps own file`).toBe(mine)
        }
      }
    }
  })
})
