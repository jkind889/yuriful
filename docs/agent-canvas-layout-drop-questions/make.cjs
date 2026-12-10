// Draws two questions the reviews of Slice 8's layout engine raised (Step 8a): where an item dropped
// into a masonry frame lands, and what a frame too narrow for its columns does.
// Every position is worked out by a small version of each candidate rule, so the drawings are true.
// Usage: node make.cjs <out dir>   (writes layout-drop-questions.html there)
//
// Put to the owner on 10 December 2026 and answered the same day: 1 C (into the column you point at),
// 2 B (fewer columns while it is narrow). Recorded in the spec, section 9.1, F11 and F12.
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

// ---------- Question 1: where a dropped item lands in masonry
// The rule built today: before or after the place under the pointer, by its upper or lower half.
function indexByHalves(pos, p) {
  let best = 0
  let bestD = Infinity
  pos.forEach((q, i) => {
    const dx = Math.max(q.x - p.x, 0, p.x - (q.x + q.w))
    const dy = Math.max(q.y - p.y, 0, p.y - (q.y + q.h))
    if (dx * dx + dy * dy < bestD) { bestD = dx * dx + dy * dy; best = i }
  })
  return p.y < pos[best].y + pos[best].h / 2 ? best : best + 1
}
// The candidate: try every position in the order and keep the one whose place is nearest the pointer.
function indexByNearestLanding(items, drop, cols, x0, y0, colW, p) {
  let best = 0
  let bestD = Infinity
  for (let i = 0; i <= items.length; i++) {
    const q = masonry([...items.slice(0, i), drop, ...items.slice(i)], cols, x0, y0, colW, GAP).pos[i]
    const d = (q.x + q.w / 2 - p.x) ** 2 + (q.y + q.h / 2 - p.y) ** 2
    if (d < bestD - 0.01) { bestD = d; best = i }
  }
  return best
}
// The candidate: every item remembers its column. A dropped item goes into the column under the pointer.
function pinned(items, cols, x0, y0, colW) {
  const hs = Array(cols).fill(0)
  const pos = []
  for (const it of items) {
    const span = it.span || 1
    const c = it.col
    const yy = Math.max(...hs.slice(c, c + span))
    const w = colW * span + GAP * (span - 1)
    const h = w / it.a
    pos.push({ x: x0 + c * (colW + GAP), y: y0 + yy, w, h })
    for (let k = c; k < c + span; k++) hs[k] = yy + h + GAP
  }
  return { pos, height: Math.max(...hs) - GAP }
}

function q1Scene(items, point, fw) {
  const cols = 3
  const fx = (VB - fw) / 2
  const x0 = fx + PAD
  const y0 = FY + PAD
  const colW = (fw - 2 * PAD - GAP * (cols - 1)) / cols
  const before = masonry(items, cols, x0, y0, colW, GAP)
  const p = point(before.pos, colW, x0, y0)
  const drop = { a: 1, k: items.length }
  const tagged = items.map((it, k) => ({ ...it, k }))
  const draw = (order, placed) => {
    let s = ''
    let bottom = 0
    order.forEach((it, i) => {
      const q = placed[i]
      bottom = Math.max(bottom, q.y + q.h)
      s += im(q.x, q.y, q.w, q.h, it.k, { sel: it.k === drop.k })
    })
    const fh = Math.max(96, bottom + PAD - FY)
    return { s: fr(fx, FY, fw, fh, 'Sleeves', 'masonry, 3 columns') + s + cursor(p.x, p.y), h: FY + fh + 12 }
  }
  // A
  const ia = indexByHalves(before.pos, p)
  const oa = [...tagged.slice(0, ia), drop, ...tagged.slice(ia)]
  const a = draw(oa, masonry(oa, cols, x0, y0, colW, GAP).pos)
  // B
  const ib = indexByNearestLanding(tagged, drop, cols, x0, y0, colW, p)
  const ob = [...tagged.slice(0, ib), drop, ...tagged.slice(ib)]
  const b = draw(ob, masonry(ob, cols, x0, y0, colW, GAP).pos)
  // C: columns as they stand today, the drop goes into the pointed column, above or below the pointed item.
  const withCols = tagged.map((it, i) => ({ ...it, col: Math.round((before.pos[i].x - x0) / (colW + GAP)) }))
  const pc = Math.max(0, Math.min(cols - 1, Math.floor((p.x - x0 + GAP / 2) / (colW + GAP))))
  const inCol = withCols.map((it, i) => ({ it, i })).filter(({ it }) => pc >= it.col && pc < it.col + (it.span || 1))
  let at = withCols.length
  for (const { i } of inCol) {
    const q = before.pos[i]
    if (p.y < q.y + q.h / 2) { at = i; break }
    at = i + 1
  }
  const oc = [...withCols.slice(0, at), { ...drop, col: pc }, ...withCols.slice(at)]
  const c = draw(oc, pinned(oc, cols, x0, y0, colW).pos)
  return { before: draw(tagged, before.pos), figs: [a, b, c] }
}

// ---------- Question 2: a frame dragged too narrow for its columns
const MIN_SLOT = 30
function q2() {
  const items = [{ a: 1.3 }, { text: 4 }, { a: 0.8 }, { a: 1.6 }, { text: 6 }, { a: 1 }, { a: 0.7 }]
  const lh = 5.2
  const sized = (w) => items.map((it) => (it.text ? { ...it, h: it.text * lh * Math.max(1, 34 / w) + 8 } : it))
  const frame = (fw, cols, colW, tag, drawnW = fw) => {
    const fx = (VB - 150) / 2
    const x0 = fx + PAD
    const m = masonry(sized(colW), cols, x0, FY + PAD, colW, GAP)
    let s = ''
    m.pos.forEach((q, i) => { s += items[i].text ? tx(q.x, q.y, q.w, q.h, Math.round((q.h - 8) / lh), lh) : im(q.x, q.y, q.w, q.h, i) })
    const fh = 100
    return { s: fr(fx, FY, drawnW, fh, '', tag) + s, h: FY + Math.max(fh, m.height + 2 * PAD) + 12, fx }
  }
  const narrow = 82
  const inside = narrow - 2 * PAD
  // A: three columns at the smallest width, running past the right edge.
  const a = frame(narrow, 3, MIN_SLOT, '3 columns')
  a.s += note(a.fx + narrow + 3, FY + 108, 'past the edge', 'start')
  // B: as many of the three as fit, each at least the smallest width.
  const fit = Math.max(1, Math.min(3, Math.floor((inside + GAP) / (MIN_SLOT + GAP))))
  const b = frame(narrow, fit, (inside - GAP * (fit - 1)) / fit, `set to 3, showing ${fit}`)
  // C: the frame stops where three columns of the smallest width still fit.
  const least = 3 * MIN_SLOT + 2 * GAP + 2 * PAD
  const c = frame(least, 3, MIN_SLOT, '3 columns')
  c.s += cursor(c.fx + narrow, FY + 44) + note(c.fx + least + 3, FY + 50, 'stops here', 'start')
  return [a, b, c]
}

function question(n, title, lede, figs, caps, extra = '') {
  const H = Math.ceil(Math.max(...figs.map((f) => f.h)))
  const cells = figs
    .map(
      (f, k) =>
        `<figure><svg viewBox="0 0 ${VB} ${H}" role="img" aria-label="${caps[k][0]}">${f.s}</svg>` +
        `<figcaption><b>${caps[k][3] ?? 'ABCD'[k] + '. '}${caps[k][0]}</b>${caps[k][1]}${caps[k][2] ? ` <span class="adds">Adds: ${caps[k][2]}</span>` : ''}</figcaption></figure>`,
    )
    .join('')
  return `<section class="q"><h3>${n}${title}</h3>${lede ? `<p class="lede">${lede}</p>` : ''}<div class="row">${cells}</div>${extra}</section>`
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

// Scene 1: a wide photo across two columns; H is dropped on its upper half, at the left.
const s1 = q1Scene(
  [{ a: 1.2 }, { a: 0.7 }, { a: 2 }, { a: 1.5, span: 2 }, { a: 1 }, { a: 0.8 }],
  (pos) => ({ x: pos[3].x + 12, y: pos[3].y + 9 }),
  150,
)
// Scene 2: no wide photo; H is dropped on the upper half of G, at the foot of the left column.
const s2 = q1Scene(
  [{ a: 0.6 }, { a: 1.4 }, { a: 1 }, { a: 1.5 }, { a: 1.2 }, { a: 0.9 }, { a: 1.6 }],
  (pos, colW, x0) => ({ x: x0 + colW / 2, y: pos[0].y + pos[0].h + 7 }),
  150,
)
const caps1 = [
  ['Before or after the photo you point at', 'G takes the next turn in the order and goes to whichever column is shortest then. That can be across the frame.', 'nothing; this is what is built.'],
  ['Wherever lands nearest the pointer', 'The frame tries every turn in the order and takes the one that puts G closest. The others are dealt out again around it.', 'a search over the order on each pointer move, and its tests.'],
  ['Into the column you point at', 'Every photo remembers its column. G goes into that column at that height and only that column moves.', 'a stored column on each item; rules for changing the number of columns, for new and pasted items and for agents; the largest of the three.'],
]
const page =
  CSS +
  '<p class="intro">Two things the reviewers of the layout arithmetic found that are yours to choose. The outlined photo is the one just dropped; the pointer is where it was let go.</p>' +
  question(
    '1. ',
    'Where a photo dropped into a masonry frame lands',
    'Masonry deals photos into the shortest column, in order. Scene one: the frame before the drop, then G dropped on the upper half of the wide photo D, at its left.',
    [s1.before, s1.figs[0], s1.figs[1]],
    [['Before the drop', 'Six photos; D is two columns wide.', '', ''], caps1[0], caps1[1]].map((c, k) => (k === 0 ? c : [c[0], c[1], c[2], 'AB'[k - 1] + '. '])),
  ) +
  question('', '', '', [s1.figs[2], s2.figs[0], s2.figs[2]], [
    [caps1[2][0], caps1[2][1], caps1[2][2], 'C. '],
    ['Scene two: A and B agree', 'Seven photos, none wide. H is dropped on the upper half of G, at the foot of the left column. It takes G’s place and G is dealt to the shortest column, on the right.', '', 'A and B. '],
    ['Scene two: into the column you point at', 'H takes G’s place and G stays in its column, under H.', '', 'C. '],
  ], '<p class="extra">A Rows or Column frame has no columns to remember, so C would apply to masonry and grid; rows would then follow A or B, whichever you prefer of those two.</p>') +
  question(
    '2. ',
    'A frame dragged too narrow for its columns',
    'A masonry frame set to three columns, dragged narrower than three columns of the smallest useful width (about the width where a note still holds a few words to a line).',
    q2(),
    [
      ['The columns run past the right edge', 'Three columns stay, at their smallest width, and stick out of the frame. This is what is built.', 'the frame’s catch area has to reach right as well as down.'],
      ['Fewer columns while it is narrow', 'The frame shows as many of its three columns as fit. Widen it and the third comes back.', 'the rule for how many fit; the setting still says 3.'],
      ['The frame stops getting narrower', 'The edge stops where three columns of the smallest width still fit. Lower the number of columns to go narrower.', 'a smallest width in the frame’s resize, and a rule for raising the number of columns in a narrow frame.'],
    ],
  )

fs.writeFileSync(path.join(outDir, 'layout-drop-questions.html'), page + '</body></html>')
