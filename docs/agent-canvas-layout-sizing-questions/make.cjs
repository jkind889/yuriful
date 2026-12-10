// Draws three sizing questions of Slice 8 (frames with layout, spec rule 56): how many columns a
// masonry or grid frame has, how tall the rows of a Rows frame are, and what a grid's cells are.
// Every position is worked out by a small version of each candidate rule, so the drawings are true.
// Usage: node make.cjs <out dir>   (writes layout-sizing-questions.html there)
//
// Put to the owner on 10 December 2026 and answered the same day: 1 A (a number you set), 2 B (a size
// you choose), 3 A (squares, and a tall note stretches its row). Recorded in the spec, section 9.1, F8 to F10.
const fs = require('fs')
const path = require('path')
const outDir = process.argv[2]

const COL = ['#c98b5e', '#7f9cb5', '#b5a26a', '#8fae8b', '#b57f93', '#8d86b8', '#c9a15e', '#6fa3a0']
const LET = 'ABCDEFGHIJ'
const r = (n) => Math.round(n * 10) / 10
const VB = 228

function wrap(inner, o = {}) {
  const t = o.angle ? ` transform="rotate(${o.angle} ${r(o.cx)} ${r(o.cy)})"` : ''
  const op = o.ghost ? ` opacity="${o.ghost === true ? 0.5 : o.ghost}"` : ''
  return `<g${t}${op}>${inner}</g>`
}
function im(x, y, w, h, i, o = {}) {
  const cx = x + w / 2
  const cy = y + h / 2
  const sel = o.sel ? ' stroke="var(--primary)" stroke-width="2"' : ''
  const fs_ = Math.min(10, Math.max(5, h * 0.6))
  return wrap(
    `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="2.5" fill="${COL[i % COL.length]}"${sel}/>` +
      `<text x="${r(cx)}" y="${r(cy + fs_ * 0.36)}" text-anchor="middle" font-size="${r(fs_)}" font-weight="600" fill="#fff">${LET[i]}</text>`,
    { ...o, cx, cy },
  )
}
// A text card: n lines at line height lh.
function tx(x, y, w, h, n, lh, o = {}) {
  const pad = Math.min(6, lh * 0.85)
  const sel = o.sel ? 'var(--primary)' : 'var(--muted-foreground)'
  let s = `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="2.5" fill="var(--background)" stroke="${sel}" stroke-width="${o.sel ? 2 : 1}"/>`
  const top = y + (h - n * lh) / 2
  for (let k = 0; k < n; k++) {
    const yy = top + lh * (k + 0.5)
    const x2 = x + w - pad - (k === n - 1 && n > 1 ? (w - 2 * pad) * 0.45 : 0)
    s += `<line x1="${r(x + pad)}" y1="${r(yy)}" x2="${r(x2)}" y2="${r(yy)}" stroke="var(--muted-foreground)" stroke-width="${r(Math.max(0.5, lh * 0.26))}" stroke-linecap="round"/>`
  }
  return wrap(s, { ...o, cx: x + w / 2, cy: y + h / 2 })
}
const slot = (x, y, w, h) =>
  `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="2.5" fill="none" stroke="var(--primary)" stroke-width="1.5" stroke-dasharray="4 3"/>`
const hole = (x, y, w, h) =>
  `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="2.5" fill="none" stroke="var(--muted-foreground)" stroke-width="1" stroke-dasharray="2 3"/>`
function fr(x, y, w, h, name, tag) {
  return (
    `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="5" fill="var(--card)" stroke="var(--border)" stroke-width="1.2"/>` +
    `<text x="${r(x + 1)}" y="${r(y - 5)}" font-size="8.5" fill="var(--muted-foreground)">${name}</text>` +
    (tag ? `<text x="${r(x + w - 1)}" y="${r(y - 5)}" font-size="8.5" text-anchor="end" fill="var(--muted-foreground)">${tag}</text>` : '')
  )
}
const cursor = (x, y) =>
  `<path d="M${r(x)} ${r(y)} l0 13 l3.4 -3.2 l2.5 5.6 l2.2 -1 l-2.5 -5.5 l4.6 0 z" fill="var(--foreground)" stroke="var(--background)" stroke-width="0.9"/>`
function handles(x, y, w, h) {
  let s = `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" fill="none" stroke="var(--primary)" stroke-width="1.5"/>`
  for (const [hx, hy] of [[x, y], [x + w, y], [x, y + h], [x + w, y + h], [x + w, y + h / 2], [x, y + h / 2]])
    s += `<rect x="${r(hx - 2.5)}" y="${r(hy - 2.5)}" width="5" height="5" fill="var(--background)" stroke="var(--primary)" stroke-width="1.2"/>`
  return s
}
const note = (x, y, t, anchor = 'start') =>
  `<text x="${r(x)}" y="${r(y)}" font-size="8" text-anchor="${anchor}" fill="var(--muted-foreground)">${t}</text>`

// Masonry: equal columns, each item keeps its own height, the next item goes to the shortest column.
function masonry(items, cols, x0, y0, colW, gap) {
  const hs = Array(cols).fill(0)
  const pos = []
  for (const it of items) {
    const span = it.span || 1
    let best = 0
    let bestY = Infinity
    for (let c = 0; c + span <= cols; c++) {
      const yy = Math.max(...hs.slice(c, c + span))
      if (yy < bestY - 0.01) { bestY = yy; best = c }
    }
    const w = colW * span + gap * (span - 1)
    const h = it.h ?? w / it.a
    pos.push({ x: x0 + best * (colW + gap), y: y0 + bestY, w, h })
    for (let c = best; c < best + span; c++) hs[c] = bestY + h + gap
  }
  return { pos, height: Math.max(...hs) - gap }
}

// Justified rows: the images of a row are scaled together so the row fills the width.
function rowsGreedy(aspects, W, gap, target) {
  const rows = []
  let row = []
  for (let i = 0; i < aspects.length; i++) {
    row.push(i)
    const natural = row.reduce((s, k) => s + aspects[k] * target, 0) + gap * (row.length - 1)
    if (natural >= W) { rows.push(row); row = [] }
  }
  return { rows, last: row }
}
function rowsBalanced(aspects, W, gap, target) {
  const n = aspects.length
  let best = null
  for (let mask = 0; mask < 1 << (n - 1); mask++) {
    const rows = [[0]]
    for (let i = 1; i < n; i++) (mask >> (i - 1)) & 1 ? rows.push([i]) : rows[rows.length - 1].push(i)
    const cost = rows.reduce((s, row) => s + (rowH(row, aspects, W, gap) - target) ** 2, 0)
    if (!best || cost < best.cost) best = { rows, cost }
  }
  return best.rows
}
const rowH = (row, aspects, W, gap) => (W - gap * (row.length - 1)) / row.reduce((s, k) => s + aspects[k], 0)
function placeRows(rows, aspects, x0, y0, W, gap, heights) {
  const pos = []
  let y = y0
  rows.forEach((row, ri) => {
    const h = heights?.[ri] ?? rowH(row, aspects, W, gap)
    let x = x0
    for (const k of row) { pos[k] = { x, y, w: aspects[k] * h, h }; x += aspects[k] * h + gap }
    y += h + gap
  })
  return { pos, height: y - gap - y0 }
}

const PAD = 6
const FY = 22
const GAP = 4
const lab = (x, y, t) => `<text x="${r(x)}" y="${r(y)}" font-size="8" fill="var(--muted-foreground)">${t}</text>`

// One masonry frame of photos, drawn at (fx, FY) and fw wide with the given number of columns.
function masonryFrame(fx, fw, cols, asp, name) {
  const colW = (fw - 2 * PAD - GAP * (cols - 1)) / cols
  const m = masonry(asp.map((a) => ({ a })), cols, fx + PAD, FY + PAD, colW, GAP)
  const fh = m.height + 2 * PAD
  return { s: fr(fx, FY, fw, fh, name) + m.pos.map((p, i) => im(p.x, p.y, p.w, p.h, i)).join(''), h: FY + fh }
}
// Columns that fit: as many columns of about `want` as the inside width holds, at least one.
const columnsThatFit = (fw, want) => Math.max(1, Math.floor((fw - 2 * PAD + GAP) / (want + GAP)))

// ---------- Q1: how many columns
function q1() {
  const asp = [1.5, 0.75, 1.33, 1.0, 0.8, 1.78, 1.2, 0.9]
  const narrow = { x: 8, w: 84 }
  const wide = { x: 104, w: 116 }
  const figs = []
  {
    // A: a number you set (3). Columns stretch with the frame.
    const a = masonryFrame(narrow.x, narrow.w, 3, asp, '3 columns')
    const b = masonryFrame(wide.x, wide.w, 3, asp, 'widened: still 3')
    figs.push({ s: a.s + b.s, h: Math.max(a.h, b.h) + 10 })
  }
  {
    // B: as many as fit, each about one size.
    const want = 30
    const ca = columnsThatFit(narrow.w, want)
    const cb = columnsThatFit(wide.w, want)
    const a = masonryFrame(narrow.x, narrow.w, ca, asp, `${ca} fit`)
    const b = masonryFrame(wide.x, wide.w, cb, asp, `widened: ${cb} fit`)
    figs.push({ s: a.s + b.s, h: Math.max(a.h, b.h) + 10 })
  }
  {
    // C: as many as fit, with a choice of card size on the frame.
    const ca = columnsThatFit(100, 20)
    const cb = columnsThatFit(100, 42)
    const a = masonryFrame(8, 100, ca, asp, `Small: ${ca} fit`)
    const b = masonryFrame(120, 100, cb, asp, `Large: ${cb} fit`)
    figs.push({ s: a.s + b.s, h: Math.max(a.h, b.h) + 10 })
  }
  return figs
}

// One Rows frame: greedy rows at the target height, every row stretched to the width (the rule chosen on 8 December).
function rowsFrame(fx, fw, target, asp, name) {
  const W = fw - 2 * PAD
  const g = rowsGreedy(asp, W, GAP, target)
  const rows = g.last.length ? [...g.rows, g.last] : g.rows
  const p = placeRows(rows, asp, fx + PAD, FY + PAD, W, GAP)
  const fh = p.height + 2 * PAD
  return { s: fr(fx, FY, fw, fh, name) + p.pos.map((q, i) => im(q.x, q.y, q.w, q.h, i)).join(''), h: FY + fh }
}

// ---------- Q2: how tall the rows are
function q2() {
  const asp = [1.5, 0.75, 1.33, 1.0, 1.78, 0.8, 1.5, 1.2]
  const narrow = { x: 8, w: 84 }
  const wide = { x: 104, w: 116 }
  const figs = []
  {
    // A: one height for every Rows frame.
    const a = rowsFrame(narrow.x, narrow.w, 26, asp, 'narrow')
    const b = rowsFrame(wide.x, wide.w, 26, asp, 'widened: more per row')
    figs.push({ s: a.s + b.s, h: Math.max(a.h, b.h) + 10 })
  }
  {
    // B: a choice of row size on the frame.
    const a = rowsFrame(8, 100, 18, asp, 'Small')
    const b = rowsFrame(120, 100, 36, asp, 'Large')
    figs.push({ s: a.s + b.s, h: Math.max(a.h, b.h) + 10 })
  }
  {
    // C: the rows follow the frame: about three photos to a row at any width.
    const per = (fw) => (fw - 2 * PAD - 2 * GAP) / (3 * 1.2)
    const a = rowsFrame(narrow.x, narrow.w, per(narrow.w), asp, 'narrow')
    const b = rowsFrame(wide.x, wide.w, per(wide.w), asp, 'widened: bigger photos')
    figs.push({ s: a.s + b.s, h: Math.max(a.h, b.h) + 10 })
  }
  return figs
}

// ---------- Q3: what a grid's cells are
function q3() {
  // Five photos and one text card of ten lines, three columns.
  const items = [{ a: 1.5 }, { a: 0.7 }, { text: 10 }, { a: 1.0 }, { a: 1.78 }, { a: 0.85 }]
  const cols = 3, fx = 24, fw = 180, lh = 6.5
  const colW = (fw - 2 * PAD - GAP * (cols - 1)) / cols
  const textH = (n) => n * lh + 10
  const rowsOf = () => [items.slice(0, 3), items.slice(3, 6)]
  const draw = (rule) => {
    let y = FY + PAD
    let s = ''
    let k = 0
    for (const row of rowsOf()) {
      // The height of this row of cells under each rule.
      const natural = row.map((it) => (it.text ? textH(it.text) : colW / it.a))
      const rowH_ = rule === 'A' ? Math.max(colW, ...row.filter((it) => it.text).map((it) => textH(it.text))) : rule === 'B' ? Math.max(...natural) : colW
      row.forEach((it, c) => {
        const x = fx + PAD + c * (colW + GAP)
        s += hole(x, y, colW, rowH_)
        if (it.text) {
          const h = rule === 'C' ? Math.min(textH(it.text), colW) : textH(it.text)
          const shown = rule === 'C' ? Math.floor((colW - 10) / lh) : it.text
          s += tx(x, y, colW, h, shown, lh)
          if (rule === 'C' && shown < it.text)
            s += `<rect x="${r(x + colW - 3.5)}" y="${r(y + 3)}" width="1.6" height="${r((h - 6) * 0.6)}" rx="0.8" fill="var(--muted-foreground)"/>`
        } else {
          // A photo fitted inside its cell without cropping, in the middle of it.
          let w = colW, h = colW / it.a
          if (rule !== 'B' && h > rowH_) { h = rowH_; w = h * it.a }
          if (rule === 'B') { w = colW; h = colW / it.a }
          s += im(x + (colW - w) / 2, y + (rowH_ - h) / 2, w, h, k)
        }
        k++
      })
      y += rowH_ + GAP
    }
    const fh = y - GAP - FY + PAD
    return { s: fr(fx, FY, fw, fh, 'Grid', '3 columns') + s, h: FY + fh + 10 }
  }
  return [draw('A'), draw('B'), draw('C')]
}

function question(n, title, lede, figs, caps, extra = '') {
  const H = Math.ceil(Math.max(...figs.map((f) => f.h)))
  const cells = figs
    .map(
      (f, k) =>
        `<figure><svg viewBox="0 0 ${VB} ${H}" role="img" aria-label="${caps[k][0]}">${f.s}</svg>` +
        `<figcaption><b>${'ABCD'[k]}. ${caps[k][0]}</b>${caps[k][1]} <span class="adds">Adds: ${caps[k][2]}</span></figcaption></figure>`,
    )
    .join('')
  return `<section class="q"><h3>${n}. ${title}</h3><p class="lede">${lede}</p><div class="row">${cells}</div>${extra}</section>`
}

const CSS = `<!doctype html><html><head><meta charset="utf-8"><style>
.q{margin:0 0 30px}
.q h3{font:600 15px var(--font-sans);margin:0 0 4px}
.q p.lede{margin:0 0 10px;color:var(--muted-foreground);font-size:13px;line-height:1.45}
.q p.extra{margin:10px 0 0;font-size:12.5px;line-height:1.45}
p.intro{margin:0 0 18px;font-size:13px;line-height:1.45}
.row{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;align-items:start}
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
  '<p class="intro">Three sizes a layout frame needs that the earlier drawings assumed. Dashed boxes in question 3 are the grid’s cells.</p>' +
  question(
    1,
    'How many columns a masonry or grid frame has',
    'The same eight photos in a frame, and in that frame made wider.',
    q1(),
    [
      ['A number you set', 'The frame has three columns until you change the number. Widening it makes the columns, and so the photos, wider.', 'a number on the frame’s panel.'],
      ['As many as fit', 'Each column is about one width. Widening the frame adds a column and the photos are dealt out again.', 'the rule for when a column is added; no setting to store.'],
      ['As many as fit, with a size', 'As B, and the frame has a size choice: Small, Medium or Large cards.', 'B and a three-way choice on the frame’s panel.'],
    ],
  ) +
  question(
    2,
    'How tall the rows of a Rows frame are',
    'The same eight photos. Each row is stretched to the frame’s width, as you chose, so its height ends near the height aimed for.',
    q2(),
    [
      ['One height', 'Every Rows frame aims for the same row height. A wider frame gets more photos to a row.', 'nothing to set or store.'],
      ['A size you choose', 'The frame has a size choice: Small, Medium or Large rows.', 'a three-way choice on the frame’s panel.'],
      ['It follows the frame', 'About three photos to a row at any width, so widening the frame makes the photos bigger.', 'the rule for the aim; nothing to set.'],
    ],
  ) +
  question(
    3,
    'What a grid’s cells are',
    'Five photos and one note of ten lines, in three columns. A photo is fitted inside its cell without cropping.',
    q3(),
    [
      ['Squares, and a tall note stretches its row', 'Cells are squares. A note taller than a square makes the cells of its row taller.', 'a row-height rule for notes.'],
      ['Each row as tall as its tallest card', 'No fixed shape: every card is as wide as its column and the row takes the tallest one’s height.', 'nothing; rows are uneven and wide photos leave short rows.'],
      ['Squares always', 'Cells are always squares. A note taller than its cell is cut to it and scrolls, as a fixed-height text does today.', 'setting a height on the note, which stays when it leaves the frame.'],
    ],
  )

fs.writeFileSync(path.join(outDir, 'layout-sizing-questions.html'), page + '</body></html>')
