// Draws the choices made on 11 December 2026 for a Grid frame (plan rules G2, G5 and G6 of Slice 8),
// each beside the option not taken. Every position is worked out by a small version of the rule,
// so the drawings are true.
// Usage: node make.cjs <out dir>   (writes layout-grid-questions.html there)
//
// Decided by the coordinator under the owner's go-ahead for the night; left for the owner to overturn.
const fs = require('fs')
const path = require('path')
const outDir = process.argv[2]

const COL = ['#c98b5e', '#7f9cb5', '#b5a26a', '#8fae8b', '#b57f93', '#8d86b8', '#a3907c']
const LET = 'ABCDEFG'
const r = (n) => Math.round(n * 10) / 10
const VB = 228

const PAD = 6
const GAP = 4
const FY = 18
const FW = 150
const FX = (VB - FW) / 2
const COLS = 3
const CELL = (FW - 2 * PAD - GAP * (COLS - 1)) / COLS

// A caption under a picture: one line of small letters and the space between it and the picture.
const CAP_SIZE = 5.5
const CAP_GAP = 2
const CAP_H = CAP_SIZE * 1.3 + CAP_GAP

function im(x, y, w, h, i) {
  const fs_ = Math.min(10, Math.max(5, Math.min(w, h) * 0.5))
  return (
    `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="2.5" fill="${COL[i % COL.length]}"/>` +
    `<text x="${r(x + w / 2)}" y="${r(y + h / 2 + fs_ * 0.36)}" text-anchor="middle" font-size="${r(fs_)}" font-weight="600" fill="#fff">${LET[i]}</text>`
  )
}
function caption(x, y, w, words) {
  return `<text x="${r(x + w / 2)}" y="${r(y + CAP_GAP + CAP_SIZE * 0.85)}" text-anchor="middle" font-size="${CAP_SIZE}" fill="var(--muted-foreground)">${words}</text>`
}
function note(x, y, w, h, lines) {
  const size = 5.6
  const text = lines
    .map((line, k) => `<text x="${r(x + 3.5)}" y="${r(y + 3.5 + size * (0.82 + k * 1.3))}" font-size="${size}" fill="#3b352b">${line}</text>`)
    .join('')
  return `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="1.5" fill="#f4ecd8" stroke="#bfae84" stroke-width="0.8"/>${text}`
}
function cellMark(x, y, w, h) {
  return `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="2.5" fill="none" stroke="var(--border)" stroke-width="0.7" stroke-dasharray="2 2"/>`
}
function fr(x, y, w, h, tag) {
  return (
    `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="5" fill="var(--card)" stroke="var(--border)" stroke-width="1.2"/>` +
    `<text x="${r(x + w - 1)}" y="${r(y - 5)}" font-size="8.5" text-anchor="end" fill="var(--muted-foreground)">${tag}</text>`
  )
}

// A picture `a` wide for each unit of height, fitted inside a box.
function inside(a, w, h) {
  const width = Math.min(w, h * a)
  return { w: width, h: width / a }
}

// The grid: pieces take cells left to right, top to bottom; a two-cell piece that finds one cell left
// starts the next row. `opt.dense` lets a later one-cell piece take a cell left empty that way.
// `opt.grow` fits a picture to its whole stretched row; `opt.captionInside` fits picture and caption
// together inside the square.
function grid(items, opt = {}) {
  const slotOf = (span) => CELL * span + GAP * (span - 1)
  const rows = []
  const seat = (it, row, col) => {
    while (rows.length <= row) rows.push([])
    rows[row].push({ it, col })
  }
  let row = 0
  let col = 0
  const holes = []
  for (const it of items) {
    const span = it.span ?? 1
    if (opt.dense && span === 1 && holes.length) {
      const hole = holes.shift()
      seat(it, hole.row, hole.col)
      continue
    }
    if (col + span > COLS) {
      if (col < COLS) holes.push({ row, col })
      row++
      col = 0
    }
    seat(it, row, col)
    col += span
    if (col >= COLS) {
      row++
      col = 0
    }
  }

  // A row is as tall as a square, or as its tallest box.
  const boxOf = (it, rowH) => {
    const slot = slotOf(it.span ?? 1)
    if (it.note) return { w: slot, h: it.h, pic: null }
    const cap = it.caption ? CAP_H : 0
    const room = opt.captionInside ? CELL - cap : opt.grow ? Math.max(CELL, rowH) - cap : CELL
    const pic = inside(it.a, slot, room)
    return { w: pic.w, h: pic.h + cap, pic }
  }
  let y = FY + PAD
  const out = []
  for (const cells of rows) {
    let rowH = CELL
    for (const c of cells) rowH = Math.max(rowH, boxOf(c.it, CELL).h)
    for (const c of cells) {
      const span = c.it.span ?? 1
      const slot = slotOf(span)
      const x = FX + PAD + c.col * (CELL + GAP)
      const box = boxOf(c.it, rowH)
      const left = c.it.note ? x : x + (slot - box.w) / 2
      const top = c.it.note ? y : y + (rowH - box.h) / 2
      out.push({ ...c.it, x: left, y: top, box, cellX: x, cellY: y, cellW: slot, cellH: rowH })
    }
    y += rowH + GAP
  }
  return { placed: out, bottom: y - GAP + PAD, rows }
}

function draw(items, opt, extra = {}) {
  const g = grid(items, opt)
  const frameH = Math.max(g.bottom - FY, extra.minH ?? 0)
  let s = fr(FX, FY, FW, frameH, '3 columns')
  for (const p of g.placed) s += cellMark(p.cellX, p.cellY, p.cellW, p.cellH)
  if (extra.empty) for (const e of extra.empty(g)) s += cellMark(e.x, e.y, CELL, e.h)
  for (const p of g.placed) {
    if (p.note) s += note(p.x, p.y, p.box.w, p.box.h, p.lines)
    else {
      s += im(p.x, p.y, p.box.pic.w, p.box.pic.h, p.k)
      if (p.caption) s += caption(p.x, p.y + p.box.pic.h, p.box.pic.w, p.caption)
    }
  }
  return { s, h: FY + frameH + 12 }
}

// 1. A long note makes its row taller: what happens to the pictures beside it (G5).
const NOTE_LINES = ['Sleeve ideas:', 'grain, torn', 'edges, one', 'colour only,', 'type set', 'by hand,', 'no photo', 'of the band']
const NOTE_H = 7 + NOTE_LINES.length * 5.6 * 1.3
const stretch = [
  { k: 0, a: 1.5 },
  { note: true, h: NOTE_H, lines: NOTE_LINES },
  { k: 1, a: 0.66 },
  { k: 2, a: 0.66 },
  { k: 3, a: 1.3 },
  { k: 4, a: 1 },
]
const square = draw(stretch, {})
const grown = draw(stretch, { grow: true })

// 2. A picture with a caption under it (G6).
const captioned = [
  { k: 0, a: 1 },
  { k: 1, a: 1, caption: 'Peel, 1979' },
  { k: 2, a: 0.7 },
  { k: 3, a: 1.4 },
  { k: 4, a: 1 },
  { k: 5, a: 0.8 },
]
const capBelow = draw(captioned, {})
const capInside = draw(captioned, { captionInside: true })

// 3. A two-cell picture when one cell is left in the row (G2).
const wide = [
  { k: 0, a: 1 },
  { k: 1, a: 0.8 },
  { k: 2, a: 2.6, span: 2 },
  { k: 3, a: 1.2 },
  { k: 4, a: 1 },
]
const emptyCell = (g) => [{ x: FX + PAD + 2 * (CELL + GAP), y: FY + PAD, h: CELL }]
const hole = draw(wide, {}, { empty: emptyCell })
const dense = draw(wide, { dense: true })

function question(title, lede, figs, caps) {
  const H = Math.ceil(Math.max(...figs.map((f) => f.h)))
  const cells = figs
    .map(
      (f, k) =>
        `<figure><svg viewBox="0 0 ${VB} ${H}" role="img" aria-label="${caps[k][0]}">${f.s}</svg>` +
        `<figcaption><b>${caps[k][0]}</b>${caps[k][1]}${caps[k][2] ? ` <span class="adds">To switch: ${caps[k][2]}</span>` : ''}</figcaption></figure>`,
    )
    .join('')
  return `<section class="q"><h3>${title}</h3><p class="lede">${lede}</p><div class="row">${cells}</div></section>`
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
  '<p class="intro">Three choices I made overnight for a Grid frame, each beside the option I did not take. You settled that the cells are squares and that a tall note stretches its row; these fill in what that left open. The dashed outlines are the cells. In each pair the left drawing is what is being built.</p>' +
  question(
    '1. Pictures beside a long note',
    'A long note makes its row taller than a square. The pictures in that row can stay the size of every other picture in the frame, or use the extra height.',
    [square, grown],
    [
      ['Chosen: every picture is fitted to the same square', 'B is the size of C in the row below. Pictures sit in the middle of their cell; the note starts at the top of its own.', ''],
      [
        'Not taken: a picture grows to fill the taller row',
        'B, a tall picture, grows with the row and is now larger than C, which has the same shape. A wide picture such as A cannot grow: it is already as wide as its cell.',
        'one rule in the arrangement and its tests; a short implementer round and a review.',
      ],
    ],
  ) +
  question(
    '2. A picture with a caption under it',
    'A caption needs room of its own. It can be added under a picture fitted to the square, or the two can share the square.',
    [capBelow, capInside],
    [
      ['Chosen: the caption adds its own height', 'B is the size of A, and its caption makes the row a line taller, as a note would.', ''],
      [
        'Not taken: picture and caption share the square',
        'The rows stay exactly square, and B is smaller than A to leave room for its caption. A longer caption makes its picture smaller still.',
        'the caption measured again at each size the picture could take; an implementer round in the editor and a review.',
      ],
    ],
  ) +
  question(
    '3. A two-cell picture when one cell is left',
    'C is two cells wide and comes third. Only one cell is left in the first row.',
    [hole, dense],
    [
      ['Chosen: the cell stays empty', 'C starts the next row and D follows it. Reading the frame left to right, top to bottom, gives the order the cards are in.', ''],
      [
        'Not taken: the next card that fits moves up',
        'D takes the empty cell, ahead of C. No cell is wasted, and the cards on screen are no longer in their order: a card dropped after C can land before it.',
        'a second idea of order for drops and for what an agent reads; an engine round, an editor round and their reviews.',
      ],
    ],
  )

fs.writeFileSync(path.join(outDir, 'layout-grid-questions.html'), page + '</body></html>')
