// Draws three things the second pair of reviews of the layout engine (Step 8a, commit fb9912f5) found
// about where a card lands in a layout frame and about the Columns button.
// Every position is worked out by a small version of each candidate rule, so the drawings are true.
// Usage: node make.cjs <out dir>   (writes layout-landing-questions.html there)
//
// Put to the owner on 10 December 2026 and answered the same day: question 1, judged against the frame
// as you see it; question 2, A; question 3, A (plan rules L1 to L3).
const fs = require('fs')
const path = require('path')
const outDir = process.argv[2]

const COL = ['#c98b5e', '#7f9cb5', '#b5a26a', '#8fae8b', '#b57f93', '#8d86b8', '#c9a15e', '#6fa3a0']
const LET = 'ABCDEFGHIJ'
const r = (n) => Math.round(n * 10) / 10
const VB = 228

function im(x, y, w, h, i, o = {}) {
  const cx = x + w / 2
  const cy = y + h / 2
  const sel = o.sel ? ' stroke="var(--primary)" stroke-width="2"' : ''
  const op = o.ghost ? ` opacity="${o.ghost}"` : ''
  const fs_ = Math.min(10, Math.max(5, h * 0.6))
  const label = o.label ?? LET[i]
  return (
    `<g${op}><rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="2.5" fill="${o.fill ?? COL[i % COL.length]}"${sel}/>` +
    `<text x="${r(cx)}" y="${r(cy + fs_ * 0.36)}" text-anchor="middle" font-size="${r(fs_)}" font-weight="600" fill="#fff">${label}</text></g>`
  )
}
const hole = (x, y, w, h) =>
  `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="2.5" fill="none" stroke="var(--muted-foreground)" stroke-width="1" stroke-dasharray="2 3"/>`
function fr(x, y, w, h, tag) {
  return (
    `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="5" fill="var(--card)" stroke="var(--border)" stroke-width="1.2"/>` +
    (tag ? `<text x="${r(x + w - 1)}" y="${r(y - 5)}" font-size="8.5" text-anchor="end" fill="var(--muted-foreground)">${tag}</text>` : '')
  )
}
const cursor = (x, y) =>
  `<path d="M${r(x)} ${r(y)} l0 13 l3.4 -3.2 l2.5 5.6 l2.2 -1 l-2.5 -5.5 l4.6 0 z" fill="var(--foreground)" stroke="var(--background)" stroke-width="0.9"/>`
// Where the pointer was when the card was let go.
const mark = (x, y) =>
  `<circle cx="${r(x)}" cy="${r(y)}" r="3.2" fill="none" stroke="var(--foreground)" stroke-width="1.2"/>` +
  `<circle cx="${r(x)}" cy="${r(y)}" r="0.9" fill="var(--foreground)"/>`

const PAD = 6
const GAP = 4
const FY = 18
const FW = 150
const FX = (VB - FW) / 2
const WIDE = '#5b6f8f'
const colWidth = (cols) => (FW - 2 * PAD - GAP * (cols - 1)) / cols
const colLeft = (c, cols) => FX + PAD + c * (colWidth(cols) + GAP)
const colMiddle = (c, cols) => colLeft(c, cols) + colWidth(cols) / 2

// The engine's masonry with every column showing (plan rule M4): each card goes to the column it
// remembers, under what is there; a two-column card covers its column and the next one. A card with
// no column goes to the shortest.
function arrange(items, cols) {
  const colW = colWidth(cols)
  const hs = Array(cols).fill(0)
  const pos = []
  for (const it of items) {
    const span = it.span === 2 && cols > 1 ? 2 : 1
    let c = it.col
    if (c === undefined) {
      c = 0
      for (let k = 1; k < cols; k++) if (hs[k] < hs[c] - 0.01) c = k
    }
    const start = span === 2 && c === cols - 1 ? c - 1 : c
    let top = hs[start]
    if (span === 2) top = Math.max(top, hs[start + 1])
    const w = colW * span + GAP * (span - 1)
    const h = w / it.a
    pos.push({ x: colLeft(start, cols), y: FY + PAD + top, w, h })
    for (let k = start; k < start + span; k++) hs[k] = top + h + GAP
  }
  return { pos, height: Math.max(...hs) - GAP }
}
const covers = (p, mid) => p.x < mid && mid < p.x + p.w
// Plan rule M8 as built: in the pointed column, before the first card whose middle is below the pointer,
// else after the last card.
function indexIn(pos, mid, y) {
  let index = pos.length
  for (let i = 0; i < pos.length; i++) {
    if (!covers(pos[i], mid)) continue
    if (pos[i].y + pos[i].h / 2 > y) return i
    index = i + 1
  }
  return index
}

function draw(items, cols, o = {}) {
  const m = arrange(items, cols)
  let s = ''
  m.pos.forEach((q, i) => {
    const it = items[i]
    s += im(q.x, q.y, q.w, q.h, it.k, { sel: (o.marked ?? []).includes(it.k), fill: it.fill, label: it.label })
  })
  const fh = Math.max(o.minH ?? 100, m.height + 2 * PAD)
  return { s: (o.under ?? '') + fr(FX, FY, FW, fh, o.tag) + s + (o.over ? o.over(m) : ''), h: FY + fh + 12, m }
}

// ---------- Question 1: a card picked up and put straight back
function q1() {
  const cols = 2
  const items = [
    { k: 0, a: 0.62, col: 0 }, { k: 1, a: 1.9, col: 0 }, { k: 2, a: 1.3, col: 0 },
    { k: 3, a: 1.1, col: 1 }, { k: 4, a: 1.5, col: 1 },
  ]
  const rest = arrange(items, cols)
  const a = rest.pos[0]
  const move = { x: 5, y: 7 }
  const point = { x: a.x + a.w / 2 + move.x, y: a.y + a.h / 2 + move.y }
  const mid = colMiddle(0, cols)

  // As built: judged against the frame closed up, without the card that is being dragged.
  const others = items.filter((it) => it.k !== 0)
  const closed = arrange(others, cols)
  const builtOrder = [...others]
  builtOrder.splice(indexIn(closed.pos, mid, point.y), 0, items[0])

  // Judged against the frame as it was when the drag began, with the card still in its place.
  const target = indexIn(rest.pos, mid, point.y)
  const before = target < items.length ? items[target] : undefined
  let seenOrder = items
  if (before !== items[0]) {
    seenOrder = others.slice()
    seenOrder.splice(before ? seenOrder.indexOf(before) : seenOrder.length, 0, items[0])
  }

  const start = draw(items, cols, {
    tag: '2 columns',
    marked: [0],
    over: () => im(a.x + move.x, a.y + move.y, a.w, a.h, 0, { ghost: 0.45 }) + cursor(point.x, point.y),
  })
  const built = draw(builtOrder, cols, { tag: '2 columns', marked: [0], over: () => mark(point.x, point.y) })
  const seen = draw(seenOrder, cols, { tag: '2 columns', marked: [0], over: () => mark(point.x, point.y) })
  return [start, built, seen]
}

// ---------- Question 2: a two-column photo dropped beside a taller stack
function q2() {
  const cols = 3
  // F was dragged into the empty left column last, so it is stored after everything else.
  const items = [
    { k: 0, a: 1.3, col: 1 }, { k: 1, a: 0.9, col: 1 }, { k: 2, a: 1.5, col: 1 },
    { k: 3, a: 1.1, col: 2 }, { k: 4, a: 1.4, col: 2 },
    { k: 5, a: 1.2, col: 0 },
  ]
  const wide = { k: 6, a: 2.2, span: 2, col: 0, fill: WIDE, label: 'W' }
  const rest = arrange(items, cols)
  const f = rest.pos[5]
  const point = { x: f.x + f.w * 0.55, y: f.y + f.h * 0.3 }
  const mid = colMiddle(0, cols)
  const minH = 150

  // As built: the place among the cards of the pointed column only.
  const builtOrder = [...items]
  builtOrder.splice(indexIn(rest.pos, mid, point.y), 0, wide)

  // A. The wide photo looks at both columns it will cover: cards of either column whose middle is
  // above the pointer stay above it, the rest go below.
  const mids = [colMiddle(0, cols), colMiddle(1, cols)]
  const inPair = (i) => mids.some((m) => covers(rest.pos[i], m))
  const above = items.filter((_, i) => inPair(i) && rest.pos[i].y + rest.pos[i].h / 2 <= point.y)
  const below = items.filter((_, i) => inPair(i) && rest.pos[i].y + rest.pos[i].h / 2 > point.y)
  const outside = items.filter((_, i) => !inPair(i))
  const bothOrder = [...outside, ...above, wide, ...below]

  // B. No two-column photos in masonry: the same photo, one column wide.
  const narrow = { ...wide, span: undefined }
  const cutOrder = [...items]
  cutOrder.splice(indexIn(rest.pos, mid, point.y), 0, narrow)

  const ww = colWidth(cols) * 2 + GAP
  const start = draw(items, cols, {
    tag: '3 columns',
    minH,
    over: () => im(point.x - ww * 0.3, point.y - 12, ww, ww / wide.a, 6, { ghost: 0.3, fill: WIDE, label: '' }) + cursor(point.x, point.y),
  })
  const res = (order, extra) =>
    draw(order, cols, { tag: '3 columns', minH, marked: [6], over: (m) => (extra ? extra(m) : '') + mark(point.x, point.y) })
  const emptyAbove = (m) => {
    const w = m.pos[builtOrder.indexOf(wide)]
    return hole(colLeft(0, cols), FY + PAD, colWidth(cols), w.y - GAP - (FY + PAD))
  }
  return { start, figs: [res(bothOrder), res(cutOrder), res(builtOrder, emptyAbove)] }
}

// ---------- Question 3: the + button when another column does not fit
const PHOTOS = [
  { a: 1.5, col: 0 }, { a: 1.2, col: 0 }, { a: 1.8, col: 0 },
  { a: 1.4, col: 1 }, { a: 1.1, col: 1 },
  { a: 1.6, col: 2 }, { a: 1.3, col: 2 }, { a: 1.9, col: 2 },
].map((p, k) => ({ ...p, k }))

function stepper(n, plusOff) {
  const x = FX + 1
  const y = 2.5
  return (
    `<rect x="${r(x)}" y="${y}" width="76" height="11.5" rx="5.75" fill="var(--background)" stroke="var(--border)"/>` +
    `<text x="${r(x + 7)}" y="${y + 8.2}" font-size="7" fill="var(--muted-foreground)">Columns</text>` +
    `<text x="${r(x + 44)}" y="${y + 8.4}" font-size="8" text-anchor="middle" fill="var(--foreground)">−</text>` +
    `<text x="${r(x + 55)}" y="${y + 8.2}" font-size="7.5" font-weight="600" text-anchor="middle" fill="var(--foreground)">${n}</text>` +
    `<text x="${r(x + 66)}" y="${y + 8.4}" font-size="8" text-anchor="middle" fill="var(--foreground)"${plusOff ? ' opacity="0.28"' : ''}>+</text>`
  )
}
function q3() {
  const tag = 'room for 3'
  const dealt = PHOTOS.map((p) => ({ a: p.a, k: p.k }))
  const stops = draw(PHOTOS, 3, { tag, over: () => stepper(3, true) })
  const waits = draw(PHOTOS, 3, { tag, over: () => stepper(4, false) })
  const built = draw(dealt, 3, { tag, over: () => stepper(4, false) })
  return { figs: [stops, waits, built] }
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
  return `<section class="q">${title ? `<h3>${title}</h3>` : ''}${lede ? `<p class="lede">${lede}</p>` : ''}<div class="row">${cells}</div>${extra}</section>`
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

const blank = { s: '', h: 10 }
const none = ['', '', '']
const two = q2()
const three = q3()

const page =
  CSS +
  '<p class="intro">The second pair of reviews of the layout engine found three things about where a card lands in a masonry frame and about the Columns button. The ring marks where the pointer was when the card was let go.</p>' +
  question(
    '1. You pick up a card and let go almost at once',
    'A is tall and B, under it, is short. The pointer has moved a few pixels. This is the same in every layout, not only masonry.',
    q1(),
    [
      ['What you do', 'A is picked up by its middle and let go a moment later.', ''],
      ['As built: A and B swap', 'The place is judged against the frame closed up without A. B has slid up into A’s place, the pointer is now below B’s middle, so A goes under it.', ''],
      ['Judged against the frame as you see it', 'The place is judged against the frame as it was when the drag began, with A still in its place. A moves only when the pointer passes the middle of another card.', 'part of the engine round that question 2 needs anyway.'],
    ],
  ) +
  question(
    '2. A two-column photo is dropped beside a taller stack',
    'F was dragged into the empty left column last, so it is stored after A to E. You drag the wide photo W onto the top of the left column.',
    [two.start, blank, blank],
    [['What you do', 'W is let go over the upper half of F. It will cover the left and middle columns.', ''], none, none],
  ) +
  question(
    '',
    '',
    two.figs,
    [
      ['A. A wide photo looks at both its columns', 'Cards in either column whose middle is above the pointer stay above W; the rest go below it. Here nothing is above, so W lands at the top.', 'the engine hands the editor a new order for the cards of those two columns, not only a position. One engine round and one review round. It would be the third version of where a masonry drop lands, and wide photos are what made the first two hard.'],
      ['B. No two-column photos in masonry', 'Every card in a masonry frame is one column wide, so W lands where you point. Two-column photos stay in Grid.', 'nothing; it removes code. Columns no longer affect each other, and the side handles that set a photo’s width appear in Grid frames only. You can no longer make a photo two columns wide in a masonry frame.'],
      ['C. Leave it as built', 'W goes before F in the stored order, which is after A, B and C, so it lands under C and leaves the top of the left column empty. Dragging it again gives the same result.', 'nothing; recorded as a known limit.'],
    ],
  ) +
  question(
    '3. You press + on Columns and a fourth column does not fit',
    'The frame is wide enough for three columns of the smallest width, not four. The eight photos are grouped by hand: A, B, C on the left, D, E in the middle, F, G, H on the right. Columns reads 3 and you press +.',
    three.figs,
    [
      ['A. The + stops at what fits', 'The button is dimmed and nothing happens. Widen the frame first, then add the column.', 'a rule on the button in the next step; nothing in the engine.'],
      ['B. The number goes to 4 and nothing moves', 'The photos keep their columns. Widen the frame and the fourth column appears, empty. A frame narrowed past an empty column would likewise move nothing; only losing a column that holds something deals everything out again.', 'one more case in the engine and its tests: keep remembered columns whenever every card’s column is still showing.'],
      ['C. As built: everything is dealt out again', 'The number reads 4, three columns still show, and because one column is now counted as missing the photos are dealt out afresh. Widening the frame or Undo brings the grouping back; pressing − to go back to 3 does not, because lowering the number forgets the columns.', 'nothing.'],
    ],
  )

fs.writeFileSync(path.join(outDir, 'layout-landing-questions.html'), page + '</body></html>')
