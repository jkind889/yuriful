// Draws one thing the third pair of reviews of the layout engine (Step 8a, commit 77148dd3) found:
// a two-column photo held by its right half lands one column to the right of where it is shown.
// Every position is worked out by a small version of each candidate rule, so the drawings are true.
// Usage: node make.cjs <out dir>   (writes layout-wide-questions.html there)
//
// Put to the owner on 10 December 2026 and answered the same day: A, by where the photo is (plan rule L4).
const fs = require('fs')
const path = require('path')
const outDir = process.argv[2]

const COL = ['#c98b5e', '#7f9cb5', '#b5a26a', '#8fae8b', '#b57f93', '#8d86b8', '#c9a15e', '#6fa3a0']
const LET = 'ABCDEFGHIJ'
const r = (n) => Math.round(n * 10) / 10
const VB = 228
const WIDE = '#5b6f8f'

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
const COLS = 3
const colW = (FW - 2 * PAD - GAP * (COLS - 1)) / COLS
const STEP = colW + GAP
const colLeft = (c) => FX + PAD + c * STEP
const colMiddle = (c) => colLeft(c) + colW / 2
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n))

// The engine's masonry with every column showing (plan rule M4).
function arrange(items) {
  const hs = Array(COLS).fill(0)
  const pos = []
  for (const it of items) {
    const span = it.span === 2 ? 2 : 1
    const start = span === 2 && it.col === COLS - 1 ? it.col - 1 : it.col
    let top = hs[start]
    if (span === 2) top = Math.max(top, hs[start + 1])
    const w = colW * span + GAP * (span - 1)
    const h = w / it.a
    pos.push({ x: colLeft(start), y: FY + PAD + top, w, h })
    for (let k = start; k < start + span; k++) hs[k] = top + h + GAP
  }
  return { pos, height: Math.max(...hs) - GAP }
}
const covers = (p, mid) => p.x < mid && mid < p.x + p.w
// Plan rule M8: the column under the pointer, the nearest when it is in a gap.
const pointedColumn = (x) => clamp(Math.floor((x - FX - PAD + GAP / 2) / STEP), 0, COLS - 1)

// Plan rule L2 as built (frameLayout.ts, `dropWide`): the order of the other cards and where the wide
// card goes in it, when it covers `column` and the one to its right.
function wideOrder(others, pos, column, y) {
  const mids = [0, 1, 2].map(colMiddle)
  const inPair = (p) => covers(p, mids[column]) || covers(p, mids[column + 1])
  let last = -1
  let firstBelow = -1
  const below = others.map((_, i) => {
    if (!inPair(pos[i])) return false
    if (pos[i].y + pos[i].h / 2 <= y) {
      last = i
      return false
    }
    if (firstBelow < 0) firstBelow = i
    return true
  })
  if (firstBelow < 0) return { order: others, index: last >= 0 ? last + 1 : others.length }
  if (firstBelow > last) return { order: others, index: firstBelow }
  const taken = Array(COLS).fill(false)
  const moved = []
  for (let i = 0; i <= last; i++) {
    const cov = mids.map((m) => covers(pos[i], m))
    const joins = below[i] || cov.some((c, k) => c && taken[k])
    moved.push(joins)
    if (joins) cov.forEach((c, k) => c && (taken[k] = true))
  }
  const stay = others.filter((_, i) => i <= last && !moved[i])
  const go = others.filter((_, i) => i <= last && moved[i])
  return { order: [...stay, ...go, ...others.slice(last + 1)], index: stay.length }
}
// Plan rule M8 for a one-column card.
function narrowIndex(pos, column, y) {
  let index = pos.length
  for (let i = 0; i < pos.length; i++) {
    if (!covers(pos[i], colMiddle(column))) continue
    if (pos[i].y + pos[i].h / 2 > y) return i
    index = i + 1
  }
  return index
}

function draw(items, o = {}) {
  const m = arrange(items)
  let s = ''
  m.pos.forEach((q, i) => {
    const it = items[i]
    s += im(q.x, q.y, q.w, q.h, it.k, { sel: (o.marked ?? []).includes(it.k), fill: it.fill, label: it.label })
  })
  const fh = Math.max(o.minH ?? 100, m.height + 2 * PAD)
  return { s: fr(FX, FY, FW, fh, '3 columns') + s + (o.over ? o.over(m) : ''), h: FY + fh + 12, m }
}

function scene() {
  const W = { k: 6, a: 2.3, span: 2, col: 0, fill: WIDE, label: 'W' }
  const items = [
    { k: 0, a: 1.3, col: 0 }, { k: 1, a: 1.6, col: 1 }, { k: 2, a: 1.5, col: 2 },
    W,
    { k: 3, a: 1.2, col: 2 }, { k: 4, a: 1.5, col: 0 }, { k: 5, a: 1.2, col: 1 },
  ]
  const rest = arrange(items)
  const w = rest.pos[items.indexOf(W)]
  // W is held by its right half, near its bottom edge, and let go a little lower: just past its own place.
  const grab = { x: w.x + w.w * 0.8, y: w.y + w.h - 1.5 }
  const move = { x: 0, y: 3.5 }
  const point = { x: grab.x + move.x, y: grab.y + move.y }
  const others = items.filter((it) => it !== W)
  const otherPos = rest.pos.filter((_, i) => items[i] !== W)
  const minH = 150

  const dropWide = (column) => {
    const res = wideOrder(others, otherPos, column, point.y)
    const order = [...res.order]
    order.splice(res.index, 0, { ...W, col: column })
    return order
  }

  // As built: the pointed column is the left of the two the photo takes (the one to its left from the last column).
  const pointed = pointedColumn(point.x)
  const builtOrder = dropWide(pointed === COLS - 1 ? pointed - 1 : pointed)

  // A. By where the photo is: the two columns whose shared gap is nearest the middle of the photo as it is held.
  const middle = w.x + w.w / 2 + move.x
  const nearest = clamp(Math.round((middle - FX - PAD - colW - GAP / 2) / STEP), 0, COLS - 2)
  const photoOrder = dropWide(nearest)

  // B. No two-column photos in masonry: the same photo is one column wide, in the left column. Held
  // anywhere and let go a little lower, the pointer is over its own column, so M8 puts it back.
  const cutItems = items.map((it) => (it === W ? { ...W, a: 1.15, span: undefined, col: 0 } : it))
  const cutRest = arrange(cutItems)
  const n = cutRest.pos[cutItems.findIndex((it) => it.k === W.k)]
  const cutPoint = { x: n.x + n.w * 0.8, y: n.y + n.h + 2 }
  const cutOthers = cutItems.filter((it) => it.k !== W.k)
  const cutPos = cutRest.pos.filter((_, i) => cutItems[i].k !== W.k)
  const cutOrder = [...cutOthers]
  cutOrder.splice(narrowIndex(cutPos, pointedColumn(cutPoint.x), cutPoint.y), 0, cutItems.find((it) => it.k === W.k))

  const start = draw(items, {
    minH,
    marked: [6],
    over: () => im(w.x + move.x, w.y + move.y, w.w, w.h, 6, { ghost: 0.4, fill: WIDE, label: '' }) + cursor(point.x, point.y),
  })
  const res = (order, at = point) => draw(order, { minH, marked: [6], over: () => mark(at.x, at.y) })
  return { start, built: res(builtOrder), photo: res(photoOrder), cut: res(cutOrder, cutPoint) }
}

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
.row{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;align-items:start}
figure{margin:0}
svg{width:100%;height:auto;display:block;background:var(--secondary);border-radius:var(--radius)}
svg text{font-family:var(--font-sans)}
figcaption{font-size:12.5px;line-height:1.42;margin-top:6px}
figcaption b{display:block}
.adds{display:block;color:var(--muted-foreground)}
@media (max-width:520px){.row{grid-template-columns:1fr}}
</style></head><body>`

const s = scene()
const blank = { s: '', h: 10 }
const none = ['', '', '']

const page =
  CSS +
  '<p class="intro">The third pair of reviews of the layout engine found one more thing about a two-column photo in a masonry frame. The ring marks where the pointer was when the photo was let go.</p>' +
  question(
    'A two-column photo is held by its right half',
    'W covers the left and middle columns. You pick it up by its right half, so the pointer is over the middle column, and let go a few pixels lower, just past its bottom edge.',
    [s.start, s.built, blank],
    [
      ['What you do', 'W is let go a few pixels below where it was. Its outline is still over the left and middle columns.', ''],
      ['As built: W lands one column to the right', 'The column under the pointer becomes the left of the two W takes, so W goes to the middle and right columns, and lands under C and D because their middles are above the pointer. The same happens on any drag of W held by its right half.', ''],
      none,
    ],
  ) +
  question('', '', [s.photo, s.cut, s.built], [
    [
      'A. By where the photo is',
      'W takes the two columns its own middle is nearest, as you hold it. Up and down are still judged by the pointer. Here W has not moved sideways, so it stays.',
      'one more thing handed to the engine (the middle of the photo being dragged), one engine round and a narrow review. It would be the fourth version of where a wide photo lands.',
    ],
    [
      'B. No two-column photos in masonry',
      'W is one column wide, like every card in a masonry frame, so the pointer is always over the column it is in. Let go a few pixels lower, it stays. Two-column photos stay in Grid.',
      'nothing; it removes the reordering built this round. The side handles that set a photo’s width appear in Grid frames only.',
    ],
    [
      'C. Leave it as built',
      'A wide photo lands with its left edge in the column you point at. You learn to hold it by its left half.',
      'nothing; recorded as a known limit.',
    ],
  ])

fs.writeFileSync(path.join(outDir, 'layout-wide-questions.html'), page + '</body></html>')
