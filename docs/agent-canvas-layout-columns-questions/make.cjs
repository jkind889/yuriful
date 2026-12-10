// Draws what follows from the owner's choice of 10 December 2026 that every photo in a masonry frame
// remembers its column: what happens when a column is added, and when one goes away.
// Every position is worked out by a small version of each candidate rule, so the drawings are true.
// Usage: node make.cjs <out dir>   (writes layout-columns-questions.html there)
//
// Put to the owner on 10 December 2026 and answered the same day: 1 A (the new column starts empty),
// 2 C (everything is dealt out again). Recorded in the spec, section 9.1, F13 and F14.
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


const PAD = 6
const GAP = 4
const FY = 16
const FW = 150
const FX = (VB - FW) / 2

// Every item goes to the column it remembers; one with no column goes to the shortest, in turn.
function pinned(items, cols, colW) {
  const hs = Array(cols).fill(0)
  const pos = []
  const at = []
  for (const it of items) {
    let c = it.col
    if (c === undefined) {
      c = 0
      for (let k = 1; k < cols; k++) if (hs[k] < hs[c] - 0.01) c = k
    }
    const h = colW / it.a
    pos.push({ x: FX + PAD + c * (colW + GAP), y: FY + PAD + hs[c], w: colW, h })
    at.push(c)
    hs[c] += h + GAP
  }
  return { pos, at, height: Math.max(...hs) - GAP }
}
const colWidth = (cols) => (FW - 2 * PAD - GAP * (cols - 1)) / cols

// Eight photos the person has grouped by hand: three in the left column, two in the middle, three on the right.
const PHOTOS = [
  { a: 1.5, col: 0 }, { a: 1.2, col: 0 }, { a: 1.8, col: 0 },
  { a: 1.4, col: 1 }, { a: 1.1, col: 1 },
  { a: 1.6, col: 2 }, { a: 1.3, col: 2 }, { a: 1.9, col: 2 },
]

function draw(items, cols, tag, marked = [], extra = '') {
  const colW = colWidth(cols)
  const m = pinned(items, cols, colW)
  let s = ''
  m.pos.forEach((q, i) => { s += im(q.x, q.y, q.w, q.h, items[i].k, { sel: marked.includes(items[i].k) }) })
  const fh = Math.max(100, m.height + 2 * PAD)
  return { s: fr(FX, FY, FW, fh, '', tag) + s + extra, h: FY + fh + 12 }
}
const tagged = PHOTOS.map((p, k) => ({ ...p, k }))
const dealt = tagged.map((p) => ({ a: p.a, k: p.k }))
const before = draw(tagged, 3, '3 columns')

// ---------- Question 1: a fourth column is added
function q1() {
  const button =
    `<rect x="${r(FX + 1)}" y="3" width="62" height="10" rx="5" fill="var(--background)" stroke="var(--border)"/>` +
    `<text x="${r(FX + 32)}" y="10.2" font-size="7" text-anchor="middle" fill="var(--foreground)">Deal out again</text>`
  return [draw(tagged, 4, '4 columns'), draw(dealt, 4, '4 columns'), draw(tagged, 4, '4 columns', [], button)]
}

// ---------- Question 2: the third column goes away
function q2() {
  const gone = tagged.filter((p) => p.col === 2).map((p) => p.k)
  const kept = tagged.filter((p) => p.col < 2)
  const moved = tagged.filter((p) => p.col === 2)
  const a = draw([...kept, ...moved.map((p) => ({ a: p.a, k: p.k }))], 2, '2 columns', gone)
  const b = draw([...kept, ...moved.map((p) => ({ ...p, col: 1 }))], 2, '2 columns', gone)
  const c = draw(dealt, 2, '2 columns')
  return [a, b, c]
}

function question(title, lede, figs, caps, extra = '') {
  const H = Math.ceil(Math.max(...figs.map((f) => f.h)))
  const cells = figs
    .map(
      (f, k) =>
        `<figure>${f.s ? `<svg viewBox="0 0 ${VB} ${H}" role="img" aria-label="${caps[k][0]}">${f.s}</svg>` : ''}` +
        `<figcaption><b>${caps[k][0]}</b>${caps[k][1]}${caps[k][2] ? ` <span class="adds">Adds: ${caps[k][2]}</span>` : ''}</figcaption></figure>`,
    )
    .join('')
  return `<section class="q"><h3>${title}</h3>${lede ? `<p class="lede">${lede}</p>` : ''}<div class="row">${cells}</div>${extra}</section>`
}

const CSS = `<!doctype html><html><head><meta charset="utf-8"><style>
.q{margin:0 0 26px}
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
  '<p class="intro">You chose that every photo in a masonry frame remembers its column. Two things follow that are yours to choose.</p>' +
  question(
    'The frame both questions start from',
    '',
    [before, { s: '', h: 10 }, { s: '', h: 10 }],
    [
      ['Eight photos, grouped by hand', 'Three in the left column, two in the middle, three on the right.', ''],
      ['', '', ''],
      ['', '', ''],
    ],
  ) +
  question(
    '1. You raise the number of columns from 3 to 4',
    '',
    q1(),
    [
      ['A. The new column starts empty', 'Every photo stays in its column and gets narrower. You drag photos into the fourth column yourself.', 'nothing more.'],
      ['B. Everything is dealt out again', 'The photos are dealt into the shortest column in their order, as when layout was first turned on. Your grouping is gone; Undo brings it back.', 'nothing more.'],
      ['C. Empty, with a button to deal again', 'As A, and the frame’s panel has a Deal out again button that does B whenever you ask.', 'a command on the frame’s panel, with its undo step and tests.'],
    ],
  ) +
  question(
    '2. A column goes away: 3 columns become 2',
    'Either you lower the number, or the frame is dragged too narrow to show three (your answer B earlier). The outlined photos are the ones whose column went.',
    q2(),
    [
      ['A. To the foot of the shortest column, one by one', 'F, G and H each go under whichever remaining column is shortest at that moment. They can end in different columns.', 'nothing more.'],
      ['B. Together, under the last column left', 'F, G and H stay together and in order, under the photos of the column beside theirs.', 'nothing more.'],
      ['C. Everything is dealt out again', 'All eight are dealt into the shortest column in their order. Your grouping is gone.', 'nothing more.'],
    ],
    '<p class="extra">In all three, when the column went because the frame was too narrow, widening the frame puts every photo back where it was. When you lowered the number yourself, Undo does.</p>',
  )

fs.writeFileSync(path.join(outDir, 'layout-columns-questions.html'), page + '</body></html>')
