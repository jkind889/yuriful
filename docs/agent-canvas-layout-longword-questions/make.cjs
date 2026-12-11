// Draws one thing the first reviews of layout frames in the editor (Step 8b, commit 06f0dcbd) found:
// a text card whose longest word is wider than its column sticks out over the next column.
// Every position is worked out by a small version of each candidate rule, so the drawings are true.
// Usage: node make.cjs <out dir>   (writes layout-longword-questions.html there)
//
// Put to the owner on 11 December 2026 and answered the same day: A, the word is cut at the column's edge (plan rule L5).
const fs = require('fs')
const path = require('path')
const outDir = process.argv[2]

const COL = ['#c98b5e', '#7f9cb5', '#b5a26a', '#8fae8b', '#b57f93', '#8d86b8']
const LET = 'ABCDEF'
const r = (n) => Math.round(n * 10) / 10
const VB = 228

const PAD = 6
const GAP = 4
const FY = 18
const FW = 150
const FX = (VB - FW) / 2
const COLS = 3
const colW = (FW - 2 * PAD - GAP * (COLS - 1)) / COLS
const colLeft = (c) => FX + PAD + c * (colW + GAP)

// The note: paper with a margin, letters of one size. A letter is about 0.55 of its size wide.
const WORDS = ['Photomontage', 'ideas']
const SIZE = 9
const MARGIN = 4
const LETTER = 0.55
const LINE = 1.3
const widthOf = (s, size) => s.length * LETTER * size

function im(x, y, w, h, i) {
  const fs_ = Math.min(10, Math.max(5, h * 0.6))
  return (
    `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="2.5" fill="${COL[i % COL.length]}"/>` +
    `<text x="${r(x + w / 2)}" y="${r(y + h / 2 + fs_ * 0.36)}" text-anchor="middle" font-size="${r(fs_)}" font-weight="600" fill="#fff">${LET[i]}</text>`
  )
}
function note(x, y, w, h, lines, size) {
  const text = lines
    .map((line, k) => `<text x="${r(x + MARGIN)}" y="${r(y + MARGIN + size * (0.82 + k * LINE))}" font-size="${r(size)}" fill="#3b352b">${line}</text>`)
    .join('')
  return `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="1.5" fill="#f4ecd8" stroke="#bfae84" stroke-width="0.8" opacity="0.94"/>${text}`
}
function fr(x, y, w, h, tag) {
  return (
    `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="5" fill="var(--card)" stroke="var(--border)" stroke-width="1.2"/>` +
    `<text x="${r(x + w - 1)}" y="${r(y - 5)}" font-size="8.5" text-anchor="end" fill="var(--muted-foreground)">${tag}</text>`
  )
}

// Words put on lines no wider than `inner`; a word longer than a line is cut at the edge when `cut` is on.
function wrap(words, inner, size, cut) {
  const lines = []
  let line = ''
  for (let word of words) {
    while (cut && widthOf(word, size) > inner) {
      if (line) lines.push(line)
      line = ''
      const fit = Math.max(1, Math.floor(inner / (LETTER * size)))
      lines.push(word.slice(0, fit))
      word = word.slice(fit)
    }
    const next = line ? `${line} ${word}` : word
    if (line && widthOf(next, size) > inner) {
      lines.push(line)
      line = word
    } else line = next
  }
  if (line) lines.push(line)
  return lines
}
const heightOf = (lines, size) => 2 * MARGIN + lines.length * size * LINE - size * (LINE - 1)

// The engine's masonry with every column showing (plan rule M4): each card under what its column holds.
function arrange(items) {
  const hs = Array(COLS).fill(0)
  return items.map((it) => {
    const span = it.span ?? 1
    let top = 0
    for (let k = it.col; k < it.col + span; k++) top = Math.max(top, hs[k])
    const slot = colW * span + GAP * (span - 1)
    const h = it.h ?? slot / it.a
    for (let k = it.col; k < it.col + span; k++) hs[k] = top + h + GAP
    return { ...it, x: colLeft(it.col), y: FY + PAD + top, slot, h }
  })
}

// The same board in every drawing: photos A to E and the note, which is the fourth card and remembers the left column.
function board(n) {
  return arrange([
    { k: 0, a: 1.5, col: 0 },
    { k: 1, a: 1.2, col: 1 },
    { k: 2, a: 1.7, col: 2 },
    { note: true, col: 0, ...n },
    { k: 3, a: 1.4, col: 1 },
    { k: 4, a: 1.1, col: 2 },
  ])
}
function draw(n) {
  const placed = board(n)
  const body = placed.map((p) => (p.note ? '' : im(p.x, p.y, p.slot, p.h, p.k))).join('')
  const p = placed.find((q) => q.note)
  const paper = note(p.x, p.y, n.width ?? p.slot, p.h, n.lines, n.size)
  return { s: fr(FX, FY, FW, 128, '3 columns') + body + paper, h: FY + 128 + 12 }
}

const inner = colW - 2 * MARGIN

// As built: the words wrap at the column's width, but a card is never narrower than its longest word.
const builtLines = wrap(WORDS, inner, SIZE, false)
const builtWidth = Math.max(...builtLines.map((l) => widthOf(l, SIZE))) + 2 * MARGIN
const built = draw({ lines: builtLines, size: SIZE, h: heightOf(builtLines, SIZE), width: builtWidth })

// A. The word is cut at the column's edge.
const cutLines = wrap(WORDS, inner, SIZE, true)
const cut = draw({ lines: cutLines, size: SIZE, h: heightOf(cutLines, SIZE) })

// B. The card takes as many columns as its longest word needs: here two.
const wideInner = colW * 2 + GAP - 2 * MARGIN
const wideLines = wrap(WORDS, wideInner, SIZE, false)
const wide = draw({ lines: wideLines, size: SIZE, h: heightOf(wideLines, SIZE), span: 2 })

// C. The letters get smaller until the longest word fits.
const small = SIZE * Math.min(1, inner / Math.max(...WORDS.map((w) => widthOf(w, SIZE))))
const smallLines = wrap(WORDS, inner, small, false)
const shrunk = draw({ lines: smallLines, size: small, h: heightOf(smallLines, small) })

function question(title, lede, figs, caps) {
  const H = Math.ceil(Math.max(...figs.map((f) => f.h)))
  const cells = figs
    .map(
      (f, k) =>
        `<figure>${f.s ? `<svg viewBox="0 0 ${VB} ${H}" role="img" aria-label="${caps[k][0]}">${f.s}</svg>` : ''}` +
        `<figcaption><b>${caps[k][0]}</b>${caps[k][1]}${caps[k][2] ? ` <span class="adds">Adds: ${caps[k][2]}</span>` : ''}</figcaption></figure>`,
    )
    .join('')
  return `<section class="q">${title ? `<h3>${title}</h3>` : ''}${lede ? `<p class="lede">${lede}</p>` : ''}<div class="row">${cells}</div></section>`
}

const CSS = `<!doctype html><html><head><meta charset="utf-8"><style>
.q{margin:0 0 26px}
.q h3{font:600 15px var(--font-sans);margin:0 0 4px}
.q p.lede{margin:0 0 10px;color:var(--muted-foreground);font-size:13px;line-height:1.45}
p.intro{margin:0 0 18px;font-size:13px;line-height:1.45}
.row{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;align-items:start}
figure{margin:0}
svg{width:100%;height:auto;display:block;background:var(--secondary);border-radius:var(--radius)}
svg text{font-family:var(--font-sans)}
figcaption{font-size:12.5px;line-height:1.42;margin-top:6px}
figcaption b{display:block}
.adds{display:block;color:var(--muted-foreground)}
@media (max-width:520px){.row{grid-template-columns:1fr}}
</style></head><body>`

const page =
  CSS +
  '<p class="intro">The first reviews of layout frames in the editor found that a note can stick out of its column. The frame is the same in every drawing: five photos and one note, “Photomontage ideas”, in the left column of a three-column masonry frame. The note’s longest word is wider than a column.</p>' +
  question(
    'A note whose longest word is wider than its column',
    'A text card is never narrower than its longest word. In a narrow column that makes the card wider than the column, so it lies over the photos beside it. A long word, a title in large letters or a web address is enough.',
    [built, cut],
    [
      ['As built: the note covers the next column', 'The note keeps its word whole and is as wide as the word needs. It lies over B and D. Leaving it this way is also a choice: it would be recorded as a known limit.', 'nothing.'],
      [
        'A. The word is cut at the column’s edge',
        'The note is exactly one column wide and the word goes on to the next line where the column ends, without a hyphen. Outside a layout frame a note still keeps its words whole.',
        'a second way of wrapping for a card in a layout frame, in everything that measures, draws and pictures a text card; one implementer round and a review.',
      ],
    ],
  ) +
  question('', '', [wide, shrunk], [
    [
      'B. The note takes two columns',
      'A card whose longest word does not fit one column takes as many columns as the word needs, here two, and D goes under it. The words stay whole and the letters keep their size. Typing a long word into a note can make it jump to two columns.',
      'a width decided by the words and not by you, on top of the two-column width you can set by hand in the next step; an engine round, an editor round and their reviews.',
    ],
    [
      'C. The letters get smaller until the word fits',
      'The note is one column wide and its letters shrink just enough for the longest word. Notes in one frame can then have letters of different sizes, and the size changes with the number of columns.',
      'the scaled text planned for Rows frames in Step 8d, used here too; built with that step, and as built until then. It sets aside “a card keeps its own letter size” for this case.',
    ],
  ])

fs.writeFileSync(path.join(outDir, 'layout-longword-questions.html'), page + '</body></html>')
