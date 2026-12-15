import { describe, expect, it } from 'vitest'
import { boardFileName, findImageFile, findImageFiles, idPartOf, imageFileName, imageNameOfFile, imageTypeOfFileName, pastedImageName } from './vaultNames.ts'

/** A UUID whose first eight characters are `first8`, as the app's ids are. */
const uuid = (first8: string) => `${first8}-1a2b-4c3d-8e9f-0a1b2c3d4e5f`
/** The rest of that UUID's letters and digits, after its first eight: a file name holds them all. */
const T = '1a2b4c3d8e9f0a1b2c3d4e5f'
const image = (name: string, first8: string, type = 'image/png') => imageFileName({ id: uuid(first8), name, type })

describe('a file that arrives with a name keeps it (worked examples)', () => {
  it.each([
    ['hero-ref.png, dropped', 'hero-ref.png', '3f2a9c1e', 'image/png', `hero-ref-3f2a9c1e${T}.png`],
    ['a screenshot', 'Screenshot 2026-11-30 141233.png', '51c09e7f', 'image/png', `Screenshot 2026-11-30 141233-51c09e7f${T}.png`],
    ['IMG_2041.JPG', 'IMG_2041.JPG', '8b07d2aa', 'image/jpeg', `IMG_2041-8b07d2aa${T}.jpg`],
    ['IMG_2041.JPG copied in a file browser and pasted', 'IMG_2041.JPG', 'c05a18e2', 'image/jpeg', `IMG_2041-c05a18e2${T}.jpg`],
    ['the same hero-ref.png dropped a second time', 'hero-ref.png', 'a71b3350', 'image/png', `hero-ref-a71b3350${T}.png`],
    ['a name with characters Windows refuses', 'moodboard: final?.png', '9c44e0b3', 'image/png', `moodboard final-9c44e0b3${T}.png`],
    ['a Japanese name', 'ジャケット写真.webp', 'e2f08a15', 'image/webp', `ジャケット写真-e2f08a15${T}.webp`],
    ['cover.png that is really a JPEG', 'cover.png', '77d1c2f4', 'image/jpeg', `cover-77d1c2f4${T}.jpg`],
    ['no name', '', 'b3e7719a', 'image/png', `image-b3e7719a${T}.png`],
    ['a name Windows reserves', 'CON.png', 'b3e7719a', 'image/png', `image-b3e7719a${T}.png`],
  ])('%s', (_, name, first8, type, file) => {
    expect(image(name, first8, type)).toBe(file)
  })

  it('a name 180 characters long: its first 60 characters, then the id', () => {
    const name = 'abcdefghij'.repeat(18)
    expect(image(`${name}.png`, '4a90b6de')).toBe(`${name.slice(0, 60)}-4a90b6de${T}.png`)
  })

  it('more names Windows reserves, with or without an extension, in any case', () => {
    for (const n of ['con', 'PRN.png', 'Aux.jpg', 'nul', 'COM1.png', 'com9', 'LPT1.png', 'lpt9.gif', 'con.final.png', 'NUL .png']) expect(image(n, 'b3e7719a')).toBe(`image-b3e7719a${T}.png`)
    expect(image('COM10.png', 'b3e7719a')).toBe(`COM10-b3e7719a${T}.png`)
    expect(image('console.png', 'b3e7719a')).toBe(`console-b3e7719a${T}.png`)
  })

  it('the extension follows the type, then the name, then bin', () => {
    const ext = (type: string, name = 'pic.TIFF') => imageFileName({ id: 'abcdefgh', name, type }).split('.').pop()
    expect(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/svg+xml', 'image/bmp'].map((t) => ext(t))).toEqual(['png', 'jpg', 'gif', 'webp', 'avif', 'svg', 'bmp'])
    expect(ext('image/tiff')).toBe('tiff')
    expect(ext('', 'pic')).toBe('bin')
    expect(ext('image/x-icon', 'pic.')).toBe('bin')
    expect(ext('IMAGE/PNG')).toBe('png')
  })

  it('an id shorter than eight characters is written whole, as every id is', () => {
    expect(imageFileName({ id: 'i1', name: 'a.png', type: 'image/png' })).toBe('a-i1.png')
  })

  it('keeps a name as written: case, spaces and inner dots', () => {
    expect(image('My Photo v1.2.PNG', '12345678')).toBe(`My Photo v1.2-12345678${T}.png`)
  })
})

describe('a pasted image is named after where it lands (rule 12a, worked examples)', () => {
  it.each([
    ['onto the board "Moodboard", in no frame', 'Moodboard', null, '0d4e6a12', `moodboard-0d4e6a12${T}.png`],
    ['a second one in the same place', 'Moodboard', null, '7be3f190', `moodboard-7be3f190${T}.png`],
    ['into the frame "Hero" on "Moodboard"', 'Moodboard', 'Hero', '51c09e7f', `moodboard-hero-51c09e7f${T}.png`],
    ['into "Type & colour" on "Album review: Blonde"', 'Album review: Blonde', 'Type & colour', '9c44e0b3', `album-review-blonde-type-colour-9c44e0b3${T}.png`],
    ['onto a board still called "Untitled board"', 'Untitled board', null, 'e2f08a15', `untitled-board-e2f08a15${T}.png`],
    ['into a frame still called "Frame 3"', 'Moodboard', 'Frame 3', '77d1c2f4', `moodboard-frame-3-77d1c2f4${T}.png`],
    ['onto the board "ジャケット案"', 'ジャケット案', null, '4a90b6de', `ジャケット案-4a90b6de${T}.png`],
  ])('%s', (_, board, frame, first8, file) => {
    expect(image(pastedImageName(board, frame), first8)).toBe(file)
  })

  it('names longer than 60 characters together are cut at 60, then the id', () => {
    const name = pastedImageName('A very long board title about the record sleeves of 1970s', 'And a frame with a long name too')
    expect(name).toBe('a-very-long-board-title-about-the-record-sleeves-of-1970s-an')
    expect(name.length).toBeLessThanOrEqual(60)
    expect(image(name, '0d4e6a12')).toBe(`${name}-0d4e6a12${T}.png`)
  })

  it('keeps letters of any script with their marks; image when nothing is left', () => {
    expect(pastedImageName('Café — notes', null)).toBe('café-notes')
    expect(pastedImageName('हिन्दी', 'Ünïcode')).toBe('हिन्दी-ünïcode')
    expect(pastedImageName('!!!', null)).toBe('image')
    expect(pastedImageName('', '')).toBe('image')
    expect(pastedImageName('   ', '???')).toBe('image')
    expect(pastedImageName('---', 'Hero')).toBe('hero')
    expect(pastedImageName('CON', null)).toBe('image')
  })
})

describe('the board file name (rule 11, worked examples)', () => {
  it.each([
    ['Moodboard', 'Moodboard.board.jsonl'],
    ['Untitled board', 'Untitled board.board.jsonl'],
    ['Album review: Blonde', 'Album review Blonde.board.jsonl'],
    ['a title only of characters a file name cannot hold', '<>:"/\\|?*', 'Board.board.jsonl'],
  ].map((r) => (r.length === 2 ? [r[0]!, r[0]!, r[1]!] : r)))('%s', (_, title, file) => {
    expect(boardFileName(title!, new Set())).toBe(file)
  })

  it('a name already taken in boards/, compared without regard to case or Unicode form', () => {
    expect(boardFileName('Moodboard', new Set(['Moodboard.board.jsonl']))).toBe('Moodboard 2.board.jsonl')
    expect(boardFileName('Moodboard', new Set(['moodboard.board.jsonl', 'MOODBOARD 2.BOARD.JSONL']))).toBe('Moodboard 3.board.jsonl')
    expect(boardFileName('Café', new Set(['Cafe\u0301.board.jsonl']))).toBe('Café 2.board.jsonl')
    expect(boardFileName('Moodboard', new Set(['Moodboard.txt', 'Other.board.jsonl']))).toBe('Moodboard.board.jsonl')
    expect(boardFileName('???', new Set(['Board.board.jsonl']))).toBe('Board 2.board.jsonl')
  })

  it('a reserved title, and a title ending in dots or spaces', () => {
    expect(boardFileName('NUL', new Set())).toBe('Board.board.jsonl')
    expect(boardFileName('Notes...  ', new Set())).toBe('Notes.board.jsonl')
    expect(boardFileName('.hidden', new Set())).toBe('hidden.board.jsonl')
  })
})

describe('every name that comes out is safe on Windows and macOS', () => {
  const nasty = [
    '', ' ', '.', '..', '...png', 'a.', 'a ', ' a', 'CON', 'con.txt', 'Lpt3', 'COM¹', 'a<b>c:d"e/f\\g|h?i*j', 'tab\there', 'nul\u0000l', 'bell\u0007', 'del\u007f',
    'e\u0301', 'Cafe\u0301 notes', '😀'.repeat(40), `${'x'.repeat(59)}😀tail`, 'ジャケット写真'.repeat(12), '\u3000wide space\u3000', 'trailing dot.', 'mixed. . .',
  ]
  const refused = /[<>:"/\\|?*\p{Cc}]/u
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
  const reserved = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i
  const check = (name: string, label: string) => {
    expect(refused.test(name), `${label}: ${JSON.stringify(name)} refused character`).toBe(false)
    expect(/[. ]$/.test(name), `${label}: ends in a dot or space`).toBe(false)
    expect(name.startsWith('.'), `${label}: starts with a dot`).toBe(false)
    expect(reserved.test(name.split('.')[0]!.trimEnd()), `${label}: reserved`).toBe(false)
    expect(name, `${label}: NFC`).toBe(name.normalize('NFC'))
    expect(lone.test(name), `${label}: split surrogate pair`).toBe(false)
    expect(name.length).toBeGreaterThan(0)
  }

  it('image file names, pasted names and board file names', () => {
    for (const n of nasty) {
      for (const ext of ['', '.png', '.JPG', '.we?bp', '. ']) {
        const file = imageFileName({ id: uuid('3f2a9c1e'), name: n + ext, type: ext === '.png' ? 'image/png' : 'application/x-thing' })
        check(file, `image ${n}${ext}`)
        expect(file.slice(0, file.lastIndexOf('-')).length, 'name part').toBeLessThanOrEqual(60)
        expect(findImageFile(uuid('3f2a9c1e'), [file]), 'found again').toBe(file)
      }
      for (const m of nasty) {
        const pasted = pastedImageName(n, m)
        check(pasted, `pasted ${n} / ${m}`)
        expect(pasted.length).toBeLessThanOrEqual(60)
        expect(pasted).toBe(pasted.toLowerCase())
      }
      const board = boardFileName(n, new Set())
      check(board, `board ${n}`)
      expect(board.length - '.board.jsonl'.length).toBeLessThanOrEqual(60)
    }
  })

  it('a name of emoji is cut at 60 without splitting a pair', () => {
    const file = image(`${'x'.repeat(59)}😀tail.png`, '3f2a9c1e')
    expect(file).toBe(`${'x'.repeat(59)}-3f2a9c1e${T}.png`)
  })
})

describe('the image type a file name stands for', () => {
  it('is the inverse of the extension for the seven types Yuriful writes, and empty otherwise', () => {
    expect(['a.png', 'a.jpg', 'a.gif', 'a.webp', 'a.avif', 'a.svg', 'a.bmp'].map(imageTypeOfFileName)).toEqual(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/svg+xml', 'image/bmp'])
    for (const f of ['a.bin', 'a.tiff', 'a.jpeg', 'a', 'png', 'a.png.txt', '']) expect(imageTypeOfFileName(f), f).toBe('')
    expect(imageTypeOfFileName('IMG_2041-8b07d2aa.JPG')).toBe('image/jpeg')
    for (const [type] of [['image/png'], ['image/jpeg'], ['image/svg+xml']]) expect(imageTypeOfFileName(imageFileName({ id: 'abcdefgh', name: 'x.dat', type: type! }))).toBe(type)
  })
})

describe('finding an image by the id in its file name', () => {
  const A = uuid('3f2a9c1e')
  const W = `3f2a9c1e${T}` // A's letters and digits

  it('finds the file whose id part is exactly its id, whatever the name or extension', () => {
    expect(findImageFile(A, ['notes.md', `hero-ref-${W}.png`, `other-51c09e7f${T}.png`])).toBe(`hero-ref-${W}.png`)
    expect(findImageFile(A, [`Screenshot 2026-11-30 141233-${W}.jpg`])).toBe(`Screenshot 2026-11-30 141233-${W}.jpg`)
  })

  it('the id part is whatever follows the last hyphen before the extension', () => {
    expect(idPartOf(`hero-ref-${W}.png`)).toBe(W)
    expect(idPartOf('a-b')).toBe('b')
    expect(idPartOf('noid.png')).toBeNull()
    expect(idPartOf(`.hidden-${W}`)).toBe(W)
  })

  it('a part that is only the beginning of the id, or the id and more, fits nothing', () => {
    expect(findImageFile(A, ['hero-3f2a9c1e.png'])).toBeNull()
    expect(findImageFile(A, [`hero-${W.slice(0, 31)}.png`])).toBeNull()
    expect(findImageFile(A, [`hero-${W}0.png`])).toBeNull()
    expect(findImageFile(A, ['hero-3f2a9c1e.png', `hero-${W.slice(0, 31)}.png`, `hero-${W}.png`])).toBe(`hero-${W}.png`)
    expect(findImageFile('3f2a9c1e', ['hero-3f2a9c1e.png', `hero-${W}.png`])).toBe('hero-3f2a9c1e.png')
  })

  it('upper and lower case must be as written', () => {
    expect(findImageFile(A, [`hero-${W.toUpperCase()}.png`])).toBeNull()
    expect(findImageFile('Ab-12', ['x-ab12.png', 'y-AB12.png'])).toBeNull()
    expect(findImageFile('Ab-12', ['x-ab12.png', 'y-Ab12.png'])).toBe('y-Ab12.png')
  })

  it('two files with the id part, or none, give null: it never guesses', () => {
    expect(findImageFile(A, [`hero-${W}.png`, `copy-${W}.jpg`])).toBeNull()
    expect(findImageFile(A, [`hero-51c09e7f${T}.png`])).toBeNull()
    expect(findImageFile(A, [])).toBeNull()
    expect(findImageFile(A, [`hero-${W} 2.png`, `hero-${W} (conflicted copy).png`])).toBeNull()
    expect(findImageFile('', ['x-.png'])).toBeNull()
  })

  it('the same name listed twice is one file', () => {
    expect(findImageFile(A, [`hero-${W}.png`, `hero-${W}.png`])).toBe(`hero-${W}.png`)
  })

  it('a short id matches only a part equal to it', () => {
    expect(findImageFile('i1', ['a-i1.png'])).toBe('a-i1.png')
    expect(findImageFile('i10', ['a-i1.png'])).toBeNull()
    expect(findImageFile('i1', ['a-i10.png'])).toBeNull()
    expect(findImageFile('abcdefg', ['a-abcdefg.png', 'b-abcdefgh.png'])).toBe('a-abcdefg.png')
  })
})

describe('the id is written as its letters and digits only (rule 12)', () => {
  const A = '3f2a9c1e-7d41-4b2a-9e3f-0a1b2c3d4e5f'
  const B = '3f2a9c1e-90ab-4cde-8f01-23456789abcd'

  it('a UUID gives all 32 of its letters and digits, without its hyphens', () => {
    expect(imageFileName({ id: A, name: 'cover.png', type: 'image/png' })).toBe('cover-3f2a9c1e7d414b2a9e3f0a1b2c3d4e5f.png')
    expect(idPartOf(imageFileName({ id: A, name: 'cover.png', type: 'image/png' }))).toHaveLength(32)
  })

  it('two UUIDs sharing eight characters each find their own file in either order', () => {
    const files = [imageFileName({ id: A, name: 'cover.png', type: 'image/png' }), imageFileName({ id: B, name: 'detail.png', type: 'image/png' })]
    expect(files).toEqual(['cover-3f2a9c1e7d414b2a9e3f0a1b2c3d4e5f.png', 'detail-3f2a9c1e90ab4cde8f0123456789abcd.png'])
    for (const list of [files, [...files].reverse()]) {
      expect(findImageFile(A, list)).toBe(files[0])
      expect(findImageFile(B, list)).toBe(files[1])
    }
    // One alone is never taken for the other.
    expect(findImageFile(B, [files[0]!])).toBeNull()
    expect(findImageFile(A, [files[1]!])).toBeNull()
  })

  it('an id with punctuation is written without it and matches only ids with the same letters and digits', () => {
    const id = 'i-1_x'
    expect(imageFileName({ id, name: 'a.png', type: 'image/png' })).toBe('a-i1x.png')
    expect(findImageFile(id, ['a-i1x.png'])).toBe('a-i1x.png')
    expect(findImageFile('i1x', ['a-i1x.png'])).toBe('a-i1x.png') // reduces to the same text
    expect(findImageFile('i-1', ['a-i1x.png'])).toBeNull()
    expect(findImageFile(id, ['a-i1.png', 'b-i1x9.png'])).toBeNull()
    expect(findImageFile('---', ['x-.png', '-.png', 'y-abc.png'])).toBeNull()
  })

  it('a file is found by its id part alone; a file with an empty id part or no hyphen holds no image', () => {
    const W = '3f2a9c1e7d414b2a9e3f0a1b2c3d4e5f'
    expect(findImageFile(A, [`-${W}.png`])).toBe(`-${W}.png`)
    expect(findImageFile(A, ['hero-.png', `${W}.png`])).toBeNull()
  })

  it('a few hundred UUIDs in a handful of shared beginnings each find exactly their own file', () => {
    let s = 11
    const hex = (n: number) => Array.from({ length: n }, () => ((s = (s * 1103515245 + 12345) >>> 0) >>> 16) % 16).map((d) => d.toString(16)).join('')
    const heads = ['3f2a9c1e', '00000000', 'abcdef12', '77777777', '51c09e7f']
    const ids: string[] = []
    for (let i = 0; i < 300; i++) {
      const tail = hex(24)
      ids.push(`${heads[i % heads.length]}-${tail.slice(0, 4)}-4${tail.slice(4, 7)}-8${tail.slice(7, 10)}-${tail.slice(10, 22)}`)
    }
    const fileOf = new Map(ids.map((id, i) => [id, imageFileName({ id, name: i % 3 === 0 ? `ref ${i}.png` : 'image', type: 'image/png' })]))
    const files = [...fileOf.values()]
    expect(new Set(files).size).toBe(ids.length)
    for (const file of files) expect(idPartOf(file)).toHaveLength(32)
    for (const list of [files, [...files].reverse(), [...files].sort()]) {
      for (const id of ids) expect(findImageFile(id, list), id).toBe(fileOf.get(id))
      expect(findImageFiles(ids, list)).toEqual(fileOf)
    }
  })
})

describe("a board's images are matched to files all together (review of 2a)", () => {
  const A = '3f2a9c1e-6000-4000-8000-000000000000'
  const B = '3f2a9c1e-7000-4000-8000-000000000000'
  const cover = 'cover-3f2a9c1e600040008000000000000000.png'
  const detail = 'detail-3f2a9c1e700040008000000000000000.png'

  it('the pair is named with their whole ids', () => {
    expect(imageFileName({ id: A, name: 'cover.png', type: 'image/png' })).toBe(cover)
    expect(imageFileName({ id: B, name: 'detail.png', type: 'image/png' })).toBe(detail)
  })

  it('one entry per distinct id, in the order given', () => {
    const found = findImageFiles([B, A, B, 'zz-9'], [cover, detail])
    expect([...found.keys()]).toEqual([B, A, 'zz-9'])
    expect([...found.values()]).toEqual([detail, cover, null])
  })

  it('with every file present, each id gets what findImageFile gives it, in any file order', () => {
    for (const list of [[cover, detail], [detail, cover]]) {
      expect(findImageFiles([A, B], list)).toEqual(new Map([[A, findImageFile(A, list)], [B, findImageFile(B, list)]]))
      expect(findImageFiles([A, B], list)).toEqual(new Map([[A, cover], [B, detail]]))
    }
  })

  it('either file missing: only that image is missing, and the other keeps its own', () => {
    expect(findImageFiles([A, B], [cover])).toEqual(new Map([[A, cover], [B, null]]))
    expect(findImageFiles([A, B], [detail])).toEqual(new Map([[A, null], [B, detail]]))
  })

  it('a tie and no fit give null, as findImageFile does; an id alone keeps its file', () => {
    expect(findImageFiles([A], [cover, 'copy-3f2a9c1e600040008000000000000000.jpg', 'x-51c09e7f.png'])).toEqual(new Map([[A, null]]))
    expect(findImageFiles(['51c09e7f-0000-4000-8000-000000000000'], [cover])).toEqual(new Map([['51c09e7f-0000-4000-8000-000000000000', null]]))
    expect(findImageFiles([A], [cover])).toEqual(new Map([[A, cover]]))
    expect(findImageFiles([], [cover]).size).toBe(0)
  })

  it('ids that reduce to the same text share their file, so both are null', () => {
    expect(findImageFiles(['i-1', 'i1', 'x2'], ['a-i1.png', 'b-x2.png'])).toEqual(new Map([['i-1', null], ['i1', null], ['x2', 'b-x2.png']]))
  })

  it('stays fast for 2,000 images over a folder of 5,000 files', () => {
    const hex = (n: number) => n.toString(16).padStart(8, '0')
    const ids = Array.from({ length: 2000 }, (_, i) => `${hex(i * 7919 + 1)}-0000-4000-8000-${hex(i).padStart(12, '0')}`)
    const files = [...ids.map((id, i) => imageFileName({ id, name: `ref ${i}.png`, type: 'image/png' })), ...Array.from({ length: 3000 }, (_, i) => `other ${i}-${hex(1e9 + i)}.jpg`)]
    findImageFiles(ids, files)
    const t = performance.now()
    const found = findImageFiles(ids, files)
    expect(performance.now() - t).toBeLessThan(50)
    expect([...found.values()].every((f, i) => f === files[i])).toBe(true)
  })
})

describe('board names Windows and macOS treat as one file (review of 2a)', () => {
  it('a final sigma: ΟΣ1 is taken, so οσ1 becomes οσ1 2', () => {
    expect(boardFileName('οσ1', new Set(['ΟΣ1.board.jsonl']))).toBe('οσ1 2.board.jsonl')
    expect(boardFileName('ΟΣ1', new Set(['οσ1.board.jsonl']))).toBe('ΟΣ1 2.board.jsonl')
  })

  it('ordinary case collisions still work, and different names stay different', () => {
    expect(boardFileName('Moodboard', new Set(['MOODBOARD.board.jsonl']))).toBe('Moodboard 2.board.jsonl')
    expect(boardFileName('Straße', new Set(['STRASSE.board.jsonl']))).toBe('Straße 2.board.jsonl')
    expect(boardFileName('Moodboard', new Set(['Moodboards.board.jsonl']))).toBe('Moodboard.board.jsonl')
  })
})

describe('an animated PNG keeps its type (review of 2a)', () => {
  it('image/apng is written .apng and read back as image/apng', () => {
    const file = imageFileName({ id: '3f2a9c1e-6000-4000-8000-000000000000', name: 'motion.webp', type: 'image/apng' })
    expect(file).toBe('motion-3f2a9c1e600040008000000000000000.apng')
    expect(imageTypeOfFileName(file)).toBe('image/apng')
    expect(imageTypeOfFileName('motion-3f2a9c1e600040008000000000000000.APNG')).toBe('image/apng')
  })
})

describe('an image loaded from a folder is named after its file, without the id (rules N1 to N6)', () => {
  const ID = '3f2a9c1e-e1c9-a2f3-3f2a-9c1ee1c9a2f3'
  const R = '3f2a9c1ee1c9a2f33f2a9c1ee1c9a2f3'
  /** The name the image comes back with after a reload: its file, as Yuriful writes it, read back. */
  const roundTrip = (name: string, type = 'image/png') => imageNameOfFile(imageFileName({ id: ID, name, type }))

  it('N1: the id and the hyphen before it come off; the extension stays as the file has it', () => {
    expect(imageNameOfFile(`Train window-${R}.png`)).toBe('Train window.png')
    expect(imageNameOfFile(`hero-ref-${R}.png`)).toBe('hero-ref.png')
    expect(imageNameOfFile(`IMG_2041-${R}.jpg`)).toBe('IMG_2041.jpg')
    expect(imageNameOfFile(`cover-${R}.PNG`)).toBe('cover.PNG')
    expect(imageNameOfFile(`My Photo v1.2-${R}.png`)).toBe('My Photo v1.2.png')
    expect(imageNameOfFile(`ジャケット写真-${R}.webp`)).toBe('ジャケット写真.webp')
    expect(imageNameOfFile(`pic-${R}.tiff`)).toBe('pic.tiff')
    expect(imageNameOfFile(`pic-${R}`)).toBe('pic')
  })

  it('N1: "the id" is the id part rule 12 reads: whatever follows the last hyphen before the extension', () => {
    const cases: Array<[file: string, name: string]> = [
      [`Train window-${R}.png`, 'Train window.png'],
      [`a-b-c-${R}.png`, 'a-b-c.png'],
      ['x-i1.png', 'x.png'],
      [`my cover-${R}.png`, 'my cover.png'],
    ]
    for (const [file, name] of cases) {
      expect(imageNameOfFile(file)).toBe(name)
      const dot = name.lastIndexOf('.')
      expect(`${name.slice(0, dot)}-${idPartOf(file)}${name.slice(dot)}`).toBe(file)
    }
  })

  it('N2: a name a file name can hold in full comes back as it was given', () => {
    for (const name of ['Train window.png', 'hero-ref.png', 'IMG_2041.jpg', 'Screenshot 2026-11-30 141233.png', 'ジャケット写真.webp', 'My Photo v1.2.png', 'moodboard-hero.png', 'image.png']) {
      expect(roundTrip(name, name.endsWith('.jpg') ? 'image/jpeg' : name.endsWith('.webp') ? 'image/webp' : 'image/png')).toBe(name)
    }
  })

  it('N3: a name a file name cannot hold in full comes back in the file\'s form, without the id', () => {
    expect(roundTrip('光:影?*.png')).toBe('光影.png')
    expect(roundTrip('moodboard: final?.png')).toBe('moodboard final.png')
    const long = 'abcdefghij'.repeat(18)
    expect(roundTrip(`${long}.png`)).toBe(`${long.slice(0, 60)}.png`)
    expect(roundTrip('cover.png', 'image/jpeg')).toBe('cover.jpg')
    expect(roundTrip('CON.png')).toBe('image.png')
    expect(roundTrip('')).toBe('image.png')
  })

  it('N4: a file with nothing before the id gives image.<ext>', () => {
    expect(imageNameOfFile(`-${R}.png`)).toBe('image.png')
    expect(imageNameOfFile(`-${R}.JPG`)).toBe('image.JPG')
  })

  it('N5: a file renamed by hand that keeps its id gives the new name', () => {
    expect(imageNameOfFile(`my cover-${R}.png`)).toBe('my cover.png')
    expect(findImageFile(ID, [`my cover-${R}.png`])).toBe(`my cover-${R}.png`)
  })

  it('N6: for a file Yuriful wrote, writing the loaded image again gives that same file name, never a second id', () => {
    const names = [
      'Train window.png', 'hero-ref.png', 'IMG_2041.JPG', 'moodboard: final?.png', '光:影?*.png', 'ジャケット写真.webp', 'cover.png',
      `${'abcdefghij'.repeat(18)}.png`, '', 'CON.png', 'My Photo v1.2.PNG', 'cover', 'a-b-c.gif', 'pic.TIFF', ' spaced .png',
    ]
    const types = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/apng', 'image/tiff', '']
    for (const name of names) {
      for (const type of types) {
        const file = imageFileName({ id: ID, name, type })
        const loaded = { id: ID, name: imageNameOfFile(file), type: imageTypeOfFileName(file) }
        expect(imageFileName(loaded), `${name} as ${type}`).toBe(file)
        expect(imageNameOfFile(imageFileName(loaded)), `${name} as ${type}, twice`).toBe(loaded.name)
        expect(loaded.name).not.toContain(R)
      }
    }
  })

  it('N6: the names of N3, N4 and N5 never take a second id', () => {
    for (const file of [`-${R}.png`, `my cover-${R}.png`, `光影-${R}.png`]) {
      const again = imageFileName({ id: ID, name: imageNameOfFile(file), type: imageTypeOfFileName(file) })
      expect(again.split(R).length - 1).toBe(1)
      expect(findImageFile(ID, [file])).toBe(file)
    }
  })
})
