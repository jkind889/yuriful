import { describe, expect, it } from 'vitest'
import { createRng } from './opsRules.testkit.ts'
import {
  boardFileName, findImageFile, findImageFiles, idPartOf, imageFileName, imageTypeOfFileName, pastedImageName,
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

const reducedOf = (id: string): string => id.replace(/[^\p{L}\p{N}]/gu, '')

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
  it('rule 12 (row 1): hero-ref.png, dropped -> hero-ref-3f2a9c1ee1c9a2f33f2a9c1ee1c9a2f3.png', () => {
    expect(
      imageFileName({ id: '3f2a9c1e-e1c9-a2f3-3f2a-9c1ee1c9a2f3', name: 'hero-ref.png', type: 'image/png' }),
    ).toBe('hero-ref-3f2a9c1ee1c9a2f33f2a9c1ee1c9a2f3.png')
  })
  it('rule 12 (row 2): Screenshot 2026-11-30 141233.png -> Screenshot 2026-11-30 141233-51c09e7ff7e90c1551c09e7ff7e90c15.png', () => {
    expect(
      imageFileName({ id: '51c09e7f-f7e9-0c15-51c0-9e7ff7e90c15', name: 'Screenshot 2026-11-30 141233.png', type: 'image/png' }),
    ).toBe('Screenshot 2026-11-30 141233-51c09e7ff7e90c1551c09e7ff7e90c15.png')
  })
  it('rule 12 (row 3): IMG_2041.JPG -> IMG_2041-8b07d2aaaa2d70b88b07d2aaaa2d70b8.jpg', () => {
    expect(
      imageFileName({ id: '8b07d2aa-aa2d-70b8-8b07-d2aaaa2d70b8', name: 'IMG_2041.JPG', type: 'image/jpeg' }),
    ).toBe('IMG_2041-8b07d2aaaa2d70b88b07d2aaaa2d70b8.jpg')
  })
  it('rule 12 (row 4): IMG_2041.JPG copied in a file browser and pasted -> IMG_2041-c05a18e22e81a50cc05a18e22e81a50c.jpg', () => {
    expect(
      imageFileName({ id: 'c05a18e2-2e81-a50c-c05a-18e22e81a50c', name: 'IMG_2041.JPG', type: 'image/jpeg' }),
    ).toBe('IMG_2041-c05a18e22e81a50cc05a18e22e81a50c.jpg')
  })
  it('rule 12 (row 5): the same hero-ref.png dropped a second time -> hero-ref-a71b33500533b17aa71b33500533b17a.png', () => {
    const first = imageFileName({ id: '3f2a9c1e-e1c9-a2f3-3f2a-9c1ee1c9a2f3', name: 'hero-ref.png', type: 'image/png' })
    const second = imageFileName({ id: 'a71b3350-0533-b17a-a71b-33500533b17a', name: 'hero-ref.png', type: 'image/png' })
    expect(second).toBe('hero-ref-a71b33500533b17aa71b33500533b17a.png')
    expect(second).not.toBe(first)
  })
  it('rule 12 (row 6): moodboard: final?.png -> moodboard final-9c44e0b33b0e44c99c44e0b33b0e44c9.png', () => {
    expect(
      imageFileName({ id: '9c44e0b3-3b0e-44c9-9c44-e0b33b0e44c9', name: 'moodboard: final?.png', type: 'image/png' }),
    ).toBe('moodboard final-9c44e0b33b0e44c99c44e0b33b0e44c9.png')
  })
  it('rule 12 (row 7): ジャケット写真.webp -> ジャケット写真-e2f08a1551a80f2ee2f08a1551a80f2e.webp', () => {
    expect(
      imageFileName({ id: 'e2f08a15-51a8-0f2e-e2f0-8a1551a80f2e', name: 'ジャケット写真.webp', type: 'image/webp' }),
    ).toBe('ジャケット写真-e2f08a1551a80f2ee2f08a1551a80f2e.webp')
  })
  it('rule 12 (row 8): cover.png that is really a JPEG -> cover-77d1c2f44f2c1d7777d1c2f44f2c1d77.jpg', () => {
    expect(
      imageFileName({ id: '77d1c2f4-4f2c-1d77-77d1-c2f44f2c1d77', name: 'cover.png', type: 'image/jpeg' }),
    ).toBe('cover-77d1c2f44f2c1d7777d1c2f44f2c1d77.jpg')
  })
  it('rule 12 (row 9): a name 180 characters long -> first 60 characters, then -4a90b6deed6b09a44a90b6deed6b09a4.png', () => {
    const stem180 = 'abcdefghij'.repeat(18)
    expect(stem180).toHaveLength(180)
    expect(
      imageFileName({ id: '4a90b6de-ed6b-09a4-4a90-b6deed6b09a4', name: `${stem180}.png`, type: 'image/png' }),
    ).toBe(`${stem180.slice(0, 60)}-4a90b6deed6b09a44a90b6deed6b09a4.png`)
  })
  it('rule 12 (row 10): no usable name (empty, forbidden-only, or Windows-reserved CON) -> image-b3e7719aa9177e3bb3e7719aa9177e3b.png', () => {
    const id = 'b3e7719a-a917-7e3b-b3e7-719aa9177e3b'
    expect(imageFileName({ id, name: '', type: 'image/png' })).toBe('image-b3e7719aa9177e3bb3e7719aa9177e3b.png')
    expect(imageFileName({ id, name: '???:*.png', type: 'image/png' })).toBe('image-b3e7719aa9177e3bb3e7719aa9177e3b.png')
    expect(imageFileName({ id, name: 'CON.png', type: 'image/png' })).toBe('image-b3e7719aa9177e3bb3e7719aa9177e3b.png')
    expect(imageFileName({ id, name: 'con', type: 'image/png' })).toBe('image-b3e7719aa9177e3bb3e7719aa9177e3b.png')
  })
})

describe('rule 12a: worked examples table 2 (pasted images)', () => {
  it('rule 12a (row 1): screenshot onto "Moodboard", in no frame -> moodboard-0d4e6a1221a6e4d00d4e6a1221a6e4d0.png', () => {
    const base = pastedImageName('Moodboard', null)
    expect(base).toBe('moodboard')
    expect(
      imageFileName({ id: '0d4e6a12-21a6-e4d0-0d4e-6a1221a6e4d0', name: base, type: 'image/png' }),
    ).toBe('moodboard-0d4e6a1221a6e4d00d4e6a1221a6e4d0.png')
  })
  it('rule 12a (row 2): a second screenshot in the same place -> moodboard-7be3f190091f3eb77be3f190091f3eb7.png', () => {
    const base = pastedImageName('Moodboard', null)
    expect(
      imageFileName({ id: '7be3f190-091f-3eb7-7be3-f190091f3eb7', name: base, type: 'image/png' }),
    ).toBe('moodboard-7be3f190091f3eb77be3f190091f3eb7.png')
  })
  it('rule 12a (row 3): into the frame "Hero" on "Moodboard" -> moodboard-hero-51c09e7ff7e90c1551c09e7ff7e90c15.png', () => {
    const base = pastedImageName('Moodboard', 'Hero')
    expect(base).toBe('moodboard-hero')
    expect(
      imageFileName({ id: '51c09e7f-f7e9-0c15-51c0-9e7ff7e90c15', name: base, type: 'image/png' }),
    ).toBe('moodboard-hero-51c09e7ff7e90c1551c09e7ff7e90c15.png')
  })
  it('rule 12a (row 4): into the frame "Type & colour" on "Album review: Blonde" -> album-review-blonde-type-colour-9c44e0b33b0e44c99c44e0b33b0e44c9.png', () => {
    const base = pastedImageName('Album review: Blonde', 'Type & colour')
    expect(base).toBe('album-review-blonde-type-colour')
    expect(
      imageFileName({ id: '9c44e0b3-3b0e-44c9-9c44-e0b33b0e44c9', name: base, type: 'image/png' }),
    ).toBe('album-review-blonde-type-colour-9c44e0b33b0e44c99c44e0b33b0e44c9.png')
  })
  it('rule 12a (row 5): onto a board still called "Untitled board" -> untitled-board-e2f08a1551a80f2ee2f08a1551a80f2e.png', () => {
    const base = pastedImageName('Untitled board', null)
    expect(base).toBe('untitled-board')
    expect(
      imageFileName({ id: 'e2f08a15-51a8-0f2e-e2f0-8a1551a80f2e', name: base, type: 'image/png' }),
    ).toBe('untitled-board-e2f08a1551a80f2ee2f08a1551a80f2e.png')
  })
  it('rule 12a (row 6): into a frame still called "Frame 3" on "Moodboard" -> moodboard-frame-3-77d1c2f44f2c1d7777d1c2f44f2c1d77.png', () => {
    const base = pastedImageName('Moodboard', 'Frame 3')
    expect(base).toBe('moodboard-frame-3')
    expect(
      imageFileName({ id: '77d1c2f4-4f2c-1d77-77d1-c2f44f2c1d77', name: base, type: 'image/png' }),
    ).toBe('moodboard-frame-3-77d1c2f44f2c1d7777d1c2f44f2c1d77.png')
  })
  it('rule 12a (row 7): onto the board "ジャケット案" -> ジャケット案-4a90b6deed6b09a44a90b6deed6b09a4.png', () => {
    const base = pastedImageName('ジャケット案', null)
    expect(base).toBe('ジャケット案')
    expect(
      imageFileName({ id: '4a90b6de-ed6b-09a4-4a90-b6deed6b09a4', name: base, type: 'image/png' }),
    ).toBe('ジャケット案-4a90b6deed6b09a44a90b6deed6b09a4.png')
  })
  it('rule 12a (row 8): "Copy image" in a web browser, then pasted -> uses pastedImageName (same rule)', () => {
    const base = pastedImageName('Moodboard', 'Hero')
    expect(
      imageFileName({ id: '11aa22bb-4c7d-4e9f-8a1b-2c3d4e5f6a7b', name: base, type: 'image/png' }),
    ).toBe('moodboard-hero-11aa22bb4c7d4e9f8a1b2c3d4e5f6a7b.png')
  })
  it('rule 12a (row 9): frame renamed or image moved -> file keeps its given name and findImageFile still finds it', () => {
    const id = '51c09e7f-f7e9-0c15-51c0-9e7ff7e90c15'
    const given = pastedImageName('Moodboard', 'Hero')
    const file = imageFileName({ id, name: given, type: 'image/png' })
    expect(file).toBe('moodboard-hero-51c09e7ff7e90c1551c09e7ff7e90c15.png')
    expect(pastedImageName('Moodboard', 'Renamed Frame')).toBe('moodboard-renamed-frame')
    expect(imageFileName({ id, name: given, type: 'image/png' })).toBe(file)
    expect(findImageFile(id, [file])).toBe(file)
  })
  it('rule 12a (row 10): board and frame names together pass 60 characters -> cut at 60, then the whole id', () => {
    const board = 'A'.repeat(35)
    const frame = 'B'.repeat(35)
    const expectedBase = `${'a'.repeat(35)}-${'b'.repeat(24)}`
    expect(expectedBase).toHaveLength(60)
    const base = pastedImageName(board, frame)
    expect(base).toBe(expectedBase)
    expect(
      imageFileName({ id: '12345678-4b7d-4c2a-9e1f-0a6b5c8d7e2f', name: base, type: 'image/png' }),
    ).toBe(`${expectedBase}-123456784b7d4c2a9e1f0a6b5c8d7e2f.png`)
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
  it('rule 12: maps every extension written by imageFileName back to its MIME type, and returns "" for non-images', () => {
    for (const type of SUPPORTED_IMAGE_TYPES) {
      const file = imageFileName({ id: '3f2a9c1e-4b7d-4c2a-9e1f-0a6b5c8d7e2f', name: 'sample.bin', type })
      expect(imageTypeOfFileName(file), type).toBe(type)
      expect(imageTypeOfFileName(file.toUpperCase()), `${type} uppercase`).toBe(type)
    }
    expect(imageTypeOfFileName('notes.txt')).toBe('')
    expect(imageTypeOfFileName('board.board.jsonl')).toBe('')
    expect(imageTypeOfFileName('no-extension')).toBe('')
    expect(imageTypeOfFileName('')).toBe('')
  })

  it('rule C: animated PNG keeps .apng extension and image/apng type', () => {
    const file = imageFileName({ id: '3f2a9c1e-4b7d-4c2a-9e1f-0a6b5c8d7e2f', name: 'motion.webp', type: 'image/apng' })
    expect(file).toBe('motion-3f2a9c1e4b7d4c2a9e1f0a6b5c8d7e2f.apng')
    expect(imageTypeOfFileName('motion-3f2a9c1e4b7d4c2a9e1f0a6b5c8d7e2f.apng')).toBe('image/apng')
    expect(imageTypeOfFileName('MOTION-3F2A9C1E4B7D4C2A9E1F0A6B5C8D7E2F.APNG')).toBe('image/apng')
  })
})

describe('rules 11, 12, 12a, 22f: safety properties over 500 seeded random names', () => {
  it('rules 11, 12, 12a, 22f: enforces Windows safety, NFC, 60-char name-part cap, surrogate integrity, and determinism across 500 seeds', () => {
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

    const imgId = '3f2a9c1e-4b7d-4c2a-9e1f-0a6b5c8d7e2f'
    const imgIdWhole = reducedOf(imgId)
    const pastedId = '51c09e7f-f7e9-0c15-51c0-9e7ff7e90c15'
    const pastedIdWhole = reducedOf(pastedId)

    for (let seed = 0; seed < 500; seed++) {
      const raw = randomName(seed)
      const rawFrame = seed % 2 === 0 ? null : randomName(seed + 500)
      const type = SUPPORTED_IMAGE_TYPES[seed % SUPPORTED_IMAGE_TYPES.length]!

      const img = imageFileName({ id: imgId, name: raw, type })
      expect(imageFileName({ id: imgId, name: raw, type }), `seed=${seed} image deterministic`).toBe(img)
      const ext = img.slice(img.lastIndexOf('.'))
      const suffix = `-${imgIdWhole}${ext}`
      expect(img.endsWith(suffix), `seed=${seed} image whole-id suffix`).toBe(true)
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
      const pastedFile = imageFileName({ id: pastedId, name: pasted, type: 'image/png' })
      const pastedSuffix = `-${pastedIdWhole}.png`
      expect(pastedFile.endsWith(pastedSuffix), `seed=${seed} pasted file whole-id suffix`).toBe(true)
      assertSafeName(pastedFile, pastedFile.slice(0, -pastedSuffix.length), '.png', `seed=${seed} pasted->imageFileName`)
    }
  })
})

describe('rule 12 (whole id): rules 1, 2, 3, 4, 7 and findImageFiles', () => {
  it('rule 1: writes every letter and digit of the id in order and in the case written, including other scripts and ids shorter than eight', () => {
    expect(
      imageFileName({ id: '3f2a9c1e-4b7d-4c2a-9e1f-0a6b5c8d7e2f', name: 'hero-ref.png', type: 'image/png' }),
    ).toBe('hero-ref-3f2a9c1e4b7d4c2a9e1f0a6b5c8d7e2f.png')
    expect(imageFileName({ id: '12-34-56-78-90-ab', name: 'photo.png', type: 'image/png' })).toBe('photo-1234567890ab.png')
    expect(imageFileName({ id: 'Ab-12_Cd.Ef!34_Gh56', name: 'ref.png', type: 'image/png' })).toBe('ref-Ab12CdEf34Gh56.png')
    expect(imageFileName({ id: 'o_m1abc_xyz12345', name: 'fallback.png', type: 'image/png' })).toBe('fallback-om1abcxyz12345.png')

    // Other scripts keep every letter and digit in order and case.
    const jpFile = imageFileName({ id: '案-1_写真-2026_ジャケット', name: 'ref.png', type: 'image/png' })
    expect(jpFile).toBe('ref-案1写真2026ジャケット.png')
    expect(idPartOf(jpFile)).toBe('案1写真2026ジャケット')
    expect(findImageFile('案-1_写真-2026_ジャケット', [jpFile])).toBe(jpFile)

    const cyrFile = imageFileName({ id: 'Эскиз-АбВг-12345678', name: 'sketch.png', type: 'image/png' })
    expect(cyrFile).toBe('sketch-ЭскизАбВг12345678.png')
    expect(findImageFile('Эскиз-АбВг-12345678', [cyrFile])).toBe(cyrFile)

    // Ids shorter than eight letters and digits are written whole.
    expect(imageFileName({ id: 'a1', name: 'cover.png', type: 'image/png' })).toBe('cover-a1.png')
    expect(imageFileName({ id: 'ab_12-cd', name: 'short.png', type: 'image/png' })).toBe('short-ab12cd.png')
    expect(imageFileName({ id: 'a-1_b', name: 'tiny.png', type: 'image/png' })).toBe('tiny-a1b.png')
    expect(imageFileName({ id: '案-1_写真', name: 'short-jp.png', type: 'image/png' })).toBe('short-jp-案1写真.png')
  })

  it('rule 1: nothing else about the name changed — the 60-character cut counts the name part only', () => {
    const id = '3f2a9c1e-4b7d-4c2a-9e1f-0a6b5c8d7e2f'
    const exact60 = 'a'.repeat(60)
    const over60 = `${'a'.repeat(60)}zzzzzzzzzz`

    const fileExact = imageFileName({ id, name: `${exact60}.png`, type: 'image/png' })
    expect(fileExact).toBe(`${exact60}-3f2a9c1e4b7d4c2a9e1f0a6b5c8d7e2f.png`)
    expect(idPartOf(fileExact)).toBe('3f2a9c1e4b7d4c2a9e1f0a6b5c8d7e2f')

    const fileOver = imageFileName({ id, name: `${over60}.png`, type: 'image/png' })
    expect(fileOver).toBe(`${exact60}-3f2a9c1e4b7d4c2a9e1f0a6b5c8d7e2f.png`)

    // Leading dot is still stripped, reserved names become `image`, extension follows MIME type.
    expect(imageFileName({ id, name: '.hidden.png', type: 'image/png' })).toBe('hidden-3f2a9c1e4b7d4c2a9e1f0a6b5c8d7e2f.png')
    expect(imageFileName({ id, name: 'CON.extra.png', type: 'image/jpeg' })).toBe('image-3f2a9c1e4b7d4c2a9e1f0a6b5c8d7e2f.jpg')
  })

  it('rule 2: matches only the exact whole id — 8-char, 31-char, and 1-char-longer files never match, and case must match', () => {
    const id = '3f2a9c1e-4b7d-4c2a-9e1f-0a6b5c8d7e2f'
    const whole = reducedOf(id)
    expect(whole).toHaveLength(32)

    const exactFile = `hero-ref-${whole}.png`
    const first8File = `hero-ref-${whole.slice(0, 8)}.png`
    const first31File = `hero-ref-${whole.slice(0, 31)}.png`
    const plusOneFile = `hero-ref-${whole}0.png`
    const upperAllFile = `hero-ref-${whole.toUpperCase()}.png`
    const upperLastFile = `hero-ref-${whole.slice(0, 31)}${whole.slice(31).toUpperCase()}.png`

    expect(findImageFile(id, [exactFile])).toBe(exactFile)
    expect(findImageFile(id, [first8File])).toBeNull()
    expect(findImageFile(id, [first31File])).toBeNull()
    expect(findImageFile(id, [plusOneFile])).toBeNull()
    expect(findImageFile(id, [upperAllFile])).toBeNull()
    expect(findImageFile(id, [upperLastFile])).toBeNull()
    expect(findImageFile(id, [first8File, first31File, plusOneFile, upperAllFile, upperLastFile])).toBeNull()

    // With the exact file alongside near-misses, only the exact file matches.
    expect(findImageFile(id, [first8File, first31File, exactFile, plusOneFile])).toBe(exactFile)
    expect([...findImageFiles([id], [first8File, first31File, plusOneFile, upperAllFile]).entries()]).toEqual([[id, null]])
    expect([...findImageFiles([id], [first8File, first31File, exactFile, plusOneFile]).entries()]).toEqual([[id, exactFile]])

    // A shorter id matches only its own exact id part, never a 32-char file that starts with it.
    expect(findImageFile(whole.slice(0, 8), [exactFile])).toBeNull()
    expect(findImageFile(whole.slice(0, 31), [exactFile])).toBeNull()
    expect(findImageFile(whole.slice(0, 8), [first8File])).toBe(first8File)

    // Mixed-case and non-Latin ids require exact case match.
    expect(findImageFile('Ab-12_Cd-Ef345678', ['ref-Ab12CdEf345678.png'])).toBe('ref-Ab12CdEf345678.png')
    expect(findImageFile('Ab-12_Cd-Ef345678', ['ref-ab12cdef345678.png'])).toBeNull()
    expect(findImageFile('Ab-12_Cd-Ef345678', ['ref-AB12CDEF345678.png'])).toBeNull()
    expect(findImageFile('Эскиз-Аб12', ['ref-ЭскизАб12.png'])).toBe('ref-ЭскизАб12.png')
    expect(findImageFile('Эскиз-Аб12', ['ref-эскизаб12.png'])).toBeNull()
  })

  it('rule 2: finds the file imageFileName created among a hundred others, handles short ids, and ignores files with no id part', () => {
    const entries = Array.from({ length: 101 }, (_, i) => {
      const hex = (0x10000000 + i * 0x01010101).toString(16).slice(0, 8)
      const tail = i.toString(16).padStart(12, '0')
      const id = `${hex}-4b7d-4c2a-9e1f-${tail}`
      const name = i % 3 === 0 ? `my-cool-ref-${i}.png` : i % 3 === 1 ? `ジャケット ${i}.webp` : `IMG_${i}.JPG`
      const type = i % 3 === 0 ? 'image/png' : i % 3 === 1 ? 'image/webp' : 'image/jpeg'
      return { id, file: imageFileName({ id, name, type }) }
    })
    const files = entries.map((e) => e.file)

    for (const idx of [0, 1, 50, 99, 100]) {
      expect(findImageFile(entries[idx]!.id, files), `entry ${idx}`).toBe(entries[idx]!.file)
    }
    expect(findImageFile('deadbeef-4b7d-4c2a-9e1f-0a6b5c8d7e2f', files)).toBeNull()
    expect(findImageFile('deadbeef-4b7d-4c2a-9e1f-0a6b5c8d7e2f', [])).toBeNull()

    // Short ids match only their exact reduced id.
    const fA1 = imageFileName({ id: 'a1', name: 'cover.png', type: 'image/png' })
    const fA10 = imageFileName({ id: 'a10', name: 'detail.png', type: 'image/png' })
    expect(findImageFile('a1', [fA10])).toBeNull()
    expect(findImageFile('a10', [fA1])).toBeNull()
    expect(findImageFile('a1', [fA1, fA10])).toBe(fA1)
    expect(findImageFile('a10', [fA1, fA10])).toBe(fA10)
    expect(findImageFile('a-1-b', ['ref-a1b.png'])).toBe('ref-a1b.png')
    expect(findImageFile('a-1-b', ['ref-a1.png', 'ref-a1b2.png'])).toBeNull()

    // Files without an id part never match.
    const noIdFiles = ['cover.png', '3f2a9c1e4b7d4c2a9e1f0a6b5c8d7e2f.png', 'hero-.png', 'README.md', '.DS_Store', '']
    expect(findImageFile('3f2a9c1e-4b7d-4c2a-9e1f-0a6b5c8d7e2f', noIdFiles)).toBeNull()
    expect(findImageFile('cover', ['cover.png'])).toBeNull()
    expect(findImageFile('hero', ['hero-.png'])).toBeNull()
  })

  it('rule 3: finds a file renamed to -<whole id>.png or to another name with the whole id part kept, and rejects an 8-char rename', () => {
    const id = '3f2a9c1e-4b7d-4c2a-9e1f-0a6b5c8d7e2f'
    const whole = reducedOf(id)
    const bareRenamed = `-${whole}.png`
    const otherName = `my-renamed-ref-final-${whole}.jpg`

    expect(idPartOf(bareRenamed)).toBe(whole)
    expect(findImageFile(id, [bareRenamed])).toBe(bareRenamed)
    expect([...findImageFiles([id], [bareRenamed]).entries()]).toEqual([[id, bareRenamed]])

    expect(idPartOf(otherName)).toBe(whole)
    expect(findImageFile(id, [otherName])).toBe(otherName)
    expect([...findImageFiles([id], [otherName]).entries()]).toEqual([[id, otherName]])

    // Keeping only the first eight characters does not match the whole id.
    expect(findImageFile(id, ['-3f2a9c1e.png'])).toBeNull()
    expect([...findImageFiles([id], ['-3f2a9c1e.png']).entries()]).toEqual([[id, null]])
  })

  it('rule 4: two files with the same id part give null; two ids with the same letters and digits give neither the file; an id with no letter or digit has no file', () => {
    const id = '3f2a9c1e-4b7d-4c2a-9e1f-0a6b5c8d7e2f'
    const whole = reducedOf(id)
    const otherId = '99aa88bb-1000-4000-8000-000000000000'
    const otherFile = imageFileName({ id: otherId, name: 'other.png', type: 'image/png' })

    // Two files sharing the same whole id part give null for that id without affecting others.
    const duplicateFiles = [`cover-${whole}.png`, `detail-${whole}.jpg`, otherFile]
    expect(findImageFile(id, duplicateFiles)).toBeNull()
    expect([...findImageFiles([id, otherId], duplicateFiles).entries()]).toEqual([
      [id, null],
      [otherId, otherFile],
    ])

    // Two ids with the same letters and digits (`a-1` and `a1`, and punctuated UUIDs) are neither given the file by findImageFiles.
    const fA1 = imageFileName({ id: 'a1', name: 'ref.png', type: 'image/png' })
    expect([...findImageFiles(['a-1', 'a1', otherId], [fA1, otherFile]).entries()]).toEqual([
      ['a-1', null],
      ['a1', null],
      [otherId, otherFile],
    ])
    const idUnderscore = '3f2a9c1e_4b7d_4c2a_9e1f_0a6b5c8d7e2f'
    const fWhole = imageFileName({ id, name: 'cover.png', type: 'image/png' })
    expect([...findImageFiles([id, idUnderscore, otherId], [fWhole, otherFile]).entries()]).toEqual([
      [id, null],
      [idUnderscore, null],
      [otherId, otherFile],
    ])

    // An id with no letter or digit has no file.
    for (const emptyId of ['', '---', '___!', ' - . ']) {
      expect(findImageFile(emptyId, [fWhole, 'hero-.png', '-.png']), `findImageFile(${JSON.stringify(emptyId)})`).toBeNull()
    }
    expect([...findImageFiles(['---', '', otherId], ['hero-.png', '-.png', otherFile]).entries()]).toEqual([
      ['---', null],
      ['', null],
      [otherId, otherFile],
    ])
  })

  it('rule 7: hero-ref-3f2a9c1e.png beside a board image whose id begins 3f2a9c1e is not found for it', () => {
    const id = '3f2a9c1e-4b7d-4c2a-9e1f-0a6b5c8d7e2f'
    const legacyEight = 'hero-ref-3f2a9c1e.png'
    const legacyTwelve = 'detail-3f2a9c1e4b7d.png'

    expect(findImageFile(id, [legacyEight])).toBeNull()
    expect(findImageFile(id, [legacyEight, legacyTwelve])).toBeNull()
    expect([...findImageFiles([id], [legacyEight]).entries()]).toEqual([[id, null]])
    expect([...findImageFiles([id], [legacyEight, legacyTwelve]).entries()]).toEqual([[id, null]])

    // An image whose whole id actually IS `3f2a9c1e` still matches `hero-ref-3f2a9c1e.png`.
    expect(findImageFile('3f2a9c1e', [legacyEight])).toBe(legacyEight)
  })

  it('rules 2 & 4: findImageFiles over two ids sharing their first 31 characters gives each its own file or null, never the other’s', () => {
    const id1 = '3f2a9c1e-4b7d-4c2a-9e1f-0a6b5c8d7e21'
    const id2 = '3f2a9c1e-4b7d-4c2a-9e1f-0a6b5c8d7e22'
    const idOther = '99aa88bb-1000-4000-8000-000000000000'
    expect(reducedOf(id1).slice(0, 31)).toBe(reducedOf(id2).slice(0, 31))
    expect(reducedOf(id1)).not.toBe(reducedOf(id2))

    const f1 = imageFileName({ id: id1, name: 'cover.png', type: 'image/png' })
    const f2 = imageFileName({ id: id2, name: 'detail.png', type: 'image/png' })
    const fOther = imageFileName({ id: idOther, name: 'other.png', type: 'image/png' })
    expect(f1).toBe('cover-3f2a9c1e4b7d4c2a9e1f0a6b5c8d7e21.png')
    expect(f2).toBe('detail-3f2a9c1e4b7d4c2a9e1f0a6b5c8d7e22.png')

    // Both files present.
    for (const files of [[f1, f2, fOther], [fOther, f2, f1]]) {
      expect([...findImageFiles([id1, id2, idOther], files).entries()]).toEqual([
        [id1, f1],
        [id2, f2],
        [idOther, fOther],
      ])
    }

    // Only the first present: first keeps its own file, second gets null (never the first's).
    for (const files of [[f1, fOther], [fOther, f1]]) {
      expect([...findImageFiles([id1, id2, idOther], files).entries()]).toEqual([
        [id1, f1],
        [id2, null],
        [idOther, fOther],
      ])
    }

    // Only the second present: first gets null (never the second's), second keeps its own file.
    for (const files of [[f2, fOther], [fOther, f2]]) {
      expect([...findImageFiles([id1, id2, idOther], files).entries()]).toEqual([
        [id1, null],
        [id2, f2],
        [idOther, fOther],
      ])
    }

    // Stray 8-char or 31-char files never match either id.
    const stray8 = 'old-3f2a9c1e.png'
    const stray31 = `almost-${reducedOf(id1).slice(0, 31)}.png`
    expect([...findImageFiles([id1, id2], [stray8, stray31]).entries()]).toEqual([
      [id1, null],
      [id2, null],
    ])
    expect([...findImageFiles([id1, id2], [f1, stray8, stray31]).entries()]).toEqual([
      [id1, f1],
      [id2, null],
    ])
    expect([...findImageFiles([id1, id2], [f2, stray8, stray31]).entries()]).toEqual([
      [id1, null],
      [id2, f2],
    ])
  })

  it('rules 2 & 4: findImageFiles preserves first-seen order, deduplicates repeated ids, accepts any Iterable, and handles empty inputs', () => {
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
  })

  it('rules 1, 2 & 4: sweep of 40 seeded partial-file removals over 120 colliding UUIDs maps every present file to its own id and every missing file to null', () => {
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
    const seenLowerFiles = new Set<string>()

    for (let i = 0; i < 120; i++) {
      let id: string
      do {
        const p8 = prefixes[i % prefixes.length]!
        const g2 = i % 3 === 0 ? rng.pick(deepSub) : randHex(4)
        id = `${p8}-${g2}-4${randHex(3)}-8${randHex(3)}-${randHex(12)}`
      } while (seenIds.has(id))
      seenIds.add(id)
      const file = imageFileName({ id, name: `img-${i}.png`, type: 'image/png' })
      expect(idPartOf(file), `id ${i}: whole reduced id`).toBe(reducedOf(id))
      const lower = file.toLowerCase()
      expect(seenLowerFiles.has(lower), `id ${i}: unique filename (${file})`).toBe(false)
      seenLowerFiles.add(lower)
      files.push(file)
      storedIds.push(id)
    }

    const ownFile = new Map<string, string>(storedIds.map((id, i) => [id, files[i]!]))

    for (let trial = 0; trial < 40; trial++) {
      const dropRate = trial === 39 ? 1 : 0.1 + rng.next() * 0.6
      const removedFiles = new Set<string>()
      for (let i = 0; i < storedIds.length; i++) {
        if (rng.chance(dropRate)) removedFiles.add(files[i]!)
      }

      const remaining = files.filter((f) => !removedFiles.has(f))
      const forward = findImageFiles(storedIds, remaining)
      const reverse = findImageFiles(storedIds, [...remaining].reverse())
      expect([...forward.keys()], `trial ${trial}: key order`).toEqual(storedIds)
      expect([...reverse.entries()], `trial ${trial}: file order independence`).toEqual([...forward.entries()])

      for (const id of storedIds) {
        const got = forward.get(id)
        const mine = ownFile.get(id)!
        if (removedFiles.has(mine)) {
          expect(got, `trial ${trial} id=${id}: removed file maps to null`).toBeNull()
        } else {
          expect(got, `trial ${trial} id=${id}: present file maps to own file`).toBe(mine)
        }
      }
    }
  })
})
