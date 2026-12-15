// Draws the placement questions of Slice 7 (spec rule 46 and section 16, item 5): where "below",
// "beside" and "wherever it fits" put an item an agent proposes, on a freeform board or frame.
// Every position is worked out by a small version of each candidate rule, so the drawings are true.
// Usage: node make.cjs <out dir>   (writes placement-questions-1.html and placement-questions-2.html there)
//
// The owner's picks, 8 December 2026 (spec section 8.1, P3 to P8): 1 A, 2 A, 3 A, 4 A, 5 B, 6 A.
const fs = require('fs')
const path = require('path')
const outDir = process.argv[2]

const COL = ['#c98b5e', '#7f9cb5', '#b5a26a', '#8fae8b', '#b57f93', '#8d86b8', '#c9a15e', '#6fa3a0']
const LET = 'ABCDEFGHIJ'
const r = (n) => Math.round(n * 10) / 10
const VB = 228
const GAP = 6

function im(o) {
  const cx = o.x + o.w / 2
  const cy = o.y + o.h / 2
  return (
    `<rect x="${r(o.x)}" y="${r(o.y)}" width="${r(o.w)}" height="${r(o.h)}" rx="2.5" fill="${COL[o.i % COL.length]}"/>` +
    `<text x="${r(cx)}" y="${r(cy + 3.6)}" text-anchor="middle" font-size="10" font-weight="600" fill="#fff">${LET[o.i]}</text>`
  )
}
function lines(x, y, w, h, n, lh, stroke) {
  let s = ''
  const top = y + (h - n * lh) / 2
  for (let k = 0; k < n; k++) {
    const yy = top + lh * (k + 0.5)
    const x2 = x + w - 6 - (k === n - 1 && n > 1 ? (w - 12) * 0.45 : 0)
    s += `<line x1="${r(x + 6)}" y1="${r(yy)}" x2="${r(x2)}" y2="${r(yy)}" stroke="${stroke}" stroke-width="1.8" stroke-linecap="round"/>`
  }
  return s
}
// The proposed item: dashed, tinted. A text card when n is given, otherwise a picture.
function nw(o) {
  let s = `<rect x="${r(o.x)}" y="${r(o.y)}" width="${r(o.w)}" height="${r(o.h)}" rx="2.5" fill="var(--primary)" fill-opacity="0.16" stroke="var(--primary)" stroke-width="1.5" stroke-dasharray="4 3"/>`
  if (o.n) s += lines(o.x, o.y, o.w, o.h, o.n, 7, 'var(--primary)')
  else s += `<text x="${r(o.x + o.w / 2)}" y="${r(o.y + o.h / 2 + 3)}" text-anchor="middle" font-size="8.5" font-weight="600" fill="var(--primary)">${o.label ?? 'new'}</text>`
  if (o.n && o.label) s += `<text x="${r(o.x - 4)}" y="${r(o.y + o.h / 2 + 3)}" text-anchor="end" font-size="8.5" font-weight="600" fill="var(--primary)">${o.label}</text>`
  return s
}
function fr(x, y, w, h, name) {
  return (
    `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="5" fill="var(--card)" stroke="var(--border)" stroke-width="1.2"/>` +
    `<text x="${r(x + 1)}" y="${r(y - 5)}" font-size="8.5" fill="var(--muted-foreground)">${name}</text>`
  )
}
const note = (x, y, t, anchor = 'start') =>
  `<text x="${r(x)}" y="${r(y)}" font-size="8" text-anchor="${anchor}" fill="var(--muted-foreground)">${t}</text>`

// Two rectangles are too close when they are nearer than the gap.
const near = (a, b, g = GAP) => a.x < b.x + b.w + g - 0.01 && b.x < a.x + a.w + g - 0.01 && a.y < b.y + b.h + g - 0.01 && b.y < a.y + a.h + g - 0.01
const clear = (rect, others) => others.every((o) => !near(rect, o))
function slide(rect, others, dx, dy) {
  const p = { ...rect }
  for (let k = 0; k < 2000 && !clear(p, others); k++) { p.x += dx; p.y += dy }
  return p
}
function nearest(w, h, ax, ay, others, b) {
  let best = null
  for (let y = b.y0; y + h <= b.y1; y += 1)
    for (let x = b.x0; x + w <= b.x1; x += 1) {
      const p = { x, y, w, h }
      if (!clear(p, others)) continue
      const d = Math.hypot(x - ax, y - ay)
      if (!best || d < best.d - 0.001) best = { ...p, d }
    }
  return best
}
function firstInReadingOrder(w, h, others, b) {
  for (let y = b.y0; y + h <= b.y1; y += 1)
    for (let x = b.x0; x + w <= b.x1; x += 1) if (clear({ x, y, w, h }, others)) return { x, y, w, h }
  return null
}
const bottom = (list) => Math.max(...list.map((o) => o.y + o.h))
const right = (list) => Math.max(...list.map((o) => o.x + o.w))
const figH = (list) => bottom(list) + 12

// ---------- Q1: "below B", the space is free: how it lines up
function q1() {
  const B = { x: 70, y: 22, w: 80, h: 58, i: 1 }
  const A = { x: 18, y: 22, w: 44, h: 58, i: 0 }
  const natW = 112, natN = 3
  const linesAt = (w) => Math.ceil((natN - 0.4) * (natW - 12) / (w - 12))
  const y = B.y + B.h + GAP
  const mk = (card) => ({ s: im(A) + im(B) + nw(card), h: figH([A, B, card]) })
  const nA = linesAt(B.w)
  return [
    mk({ x: B.x, y, w: B.w, h: nA * 7 + 6, n: nA }),
    mk({ x: B.x, y, w: natW, h: natN * 7 + 6, n: natN }),
    mk({ x: B.x + B.w / 2 - natW / 2, y, w: natW, h: natN * 7 + 6, n: natN }),
  ]
}

// ---------- Q2: "below B", but something is already there
function q2() {
  const B = { x: 70, y: 22, w: 70, h: 40, i: 1 }
  const C = { x: 40, y: 68, w: 96, h: 80, i: 2 }
  const N = { w: 50, h: 38 }
  const asked = { x: B.x, y: B.y + B.h + GAP, ...N }
  const a = slide(asked, [B, C], 0, 1)
  const c = nearest(N.w, N.h, asked.x, asked.y, [B, C], { x0: 4, y0: 4, x1: VB - 4, y1: 260 })
  const mk = (p, over) => ({ s: im(B) + im(C) + nw(p), h: figH([B, C, p]) })
  return [mk(a), mk(asked), mk(c)]
}

// ---------- Q3: "beside B", but the right side is taken
function q3() {
  const B = { x: 54, y: 30, w: 55, h: 55, i: 1 }
  const C = { x: 115, y: 30, w: 45, h: 40, i: 2 }
  const N = { w: 40, h: 40 }
  const asked = { x: B.x + B.w + GAP, y: B.y, ...N }
  const a = slide(asked, [B, C], 1, 0)
  const b = { x: B.x - GAP - N.w, y: B.y, ...N }
  const mk = (p) => ({ s: im(B) + im(C) + nw(p), h: figH([B, C, p]) })
  return [mk(a), mk(b), mk(asked)]
}

// ---------- Q4: "in frame Sleeves", a freeform frame
function q4() {
  const fx = 19, fy = 20, fw = 190, fh = 150, P = 8
  const at = (x, y, w, h, i) => ({ x: fx + x, y: fy + y, w, h, i })
  const items = [at(8, 8, 60, 50, 0), at(74, 8, 50, 50, 1), at(8, 64, 60, 40, 2), at(74, 64, 50, 40, 3)]
  const N = { w: 48, h: 30 }
  const b = { x0: fx + P, y0: fy + P, x1: fx + fw - P, y1: fy + fh - P }
  const a = firstInReadingOrder(N.w, N.h, items, b)
  const last = items[items.length - 1]
  let c = { x: last.x + last.w + GAP, y: last.y, ...N }
  if (c.x + c.w > b.x1 || !clear(c, items)) c = { x: b.x0, y: bottom(items) + GAP, ...N }
  const row = { x: b.x0, y: bottom(items) + GAP, ...N }
  const mk = (p) => ({ s: fr(fx, fy, fw, fh, 'Sleeves') + items.map(im).join('') + nw(p), h: fy + fh + 12 })
  return [mk(a), mk(c), mk(row)]
}

// ---------- Q5: "wherever it fits", with no frame or item named
function q5() {
  const items = [
    { x: 14, y: 30, w: 44, h: 36, i: 0 }, { x: 64, y: 26, w: 36, h: 50, i: 1 }, { x: 106, y: 34, w: 40, h: 32, i: 2 },
    { x: 22, y: 74, w: 40, h: 40, i: 3 }, { x: 120, y: 74, w: 34, h: 44, i: 4 }, { x: 14, y: 122, w: 50, h: 26, i: 5 },
  ]
  const view = { x: 40, y: 46, w: 112, h: 80 }
  const N = { w: 40, h: 30 }
  const a = nearest(N.w, N.h, view.x + view.w / 2 - N.w / 2, view.y + view.h / 2 - N.h / 2, items, { x0: view.x, y0: view.y, x1: view.x + view.w, y1: view.y + view.h })
  const b = { x: right(items) + GAP + 4, y: Math.min(...items.map((o) => o.y)), ...N }
  const c = { x: Math.min(...items.map((o) => o.x)), y: bottom(items) + GAP + 4, ...N }
  const viewBox = `<rect x="${view.x}" y="${view.y}" width="${view.w}" height="${view.h}" fill="none" stroke="var(--foreground)" stroke-width="1" stroke-dasharray="1 3"/>` + note(view.x + view.w, view.y + view.h + 9, 'what you are looking at', 'end')
  const H = c.y + c.h + 12
  const mk = (p) => ({ s: items.map(im).join('') + viewBox + nw(p), h: H })
  return [mk(a), mk(b), mk(c)]
}

// ---------- Q6: three new cards, all "below B"
function q6() {
  const B = { x: 20, y: 22, w: 60, h: 45, i: 1 }
  const N = { w: 60, h: 22 }
  const down = [], across = []
  for (let k = 0; k < 3; k++) {
    down.push({ ...slide({ x: B.x, y: B.y + B.h + GAP, ...N }, [B, ...down], 0, 1), n: 2, label: String(k + 1) })
    across.push({ ...slide({ x: B.x, y: B.y + B.h + GAP, ...N }, [B, ...across], 1, 0), n: 2 })
  }
  const H = figH([B, ...down])
  const tag = across.map((p, k) => `<text x="${r(p.x + p.w / 2)}" y="${r(p.y + p.h + 10)}" text-anchor="middle" font-size="8.5" font-weight="600" fill="var(--primary)">${k + 1}</text>`).join('')
  return [
    { s: im(B) + down.map(nw).join(''), h: H },
    { s: im(B) + across.map(nw).join('') + tag, h: H },
  ]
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

const HEAD = `<!doctype html><html><head><meta charset="utf-8"><style>
.q{margin:0 0 30px}
.q h3{font:600 15px var(--font-sans);margin:0 0 4px}
.q p.lede,p.intro{margin:0 0 10px;color:var(--muted-foreground);font-size:13px;line-height:1.45}
p.intro{margin-bottom:22px;color:var(--foreground)}
.row{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;align-items:start}
figure{margin:0}
svg{width:100%;height:auto;display:block;background:var(--secondary);border-radius:var(--radius)}
svg text{font-family:var(--font-sans)}
figcaption{font-size:12.5px;line-height:1.42;margin-top:6px}
figcaption b{display:block}
.adds{display:block;color:var(--muted-foreground)}
@media (max-width:520px){.row{grid-template-columns:1fr}}
</style></head><body>`
const TAIL = '</body></html>'

const page1 =
  HEAD +
  '<p class="intro">An agent says where a new thing goes in words; your tab works out the place when the proposal is shown. The dashed shape is the proposed item, before you accept it. These are about freeform boards and frames: in a frame with layout, “below B” simply means next after B in the order.</p>' +
  question(
    1,
    '“Below B”, and the space under B is free',
    'A text card, 112 wide with three lines as the agent wrote it, is proposed below photo B.',
    q1(),
    [
      ['B’s width, left edges in line', 'The card is re-wrapped to B’s width and sits under it like a caption-sized note. A proposed photo is scaled to B’s width.', 'a width rule for every kind of item; the agent’s own width is ignored.'],
      ['Its own size, left edges in line', 'The card keeps the width it came with and lines up with B’s left edge.', 'nothing beyond the left edge.'],
      ['Its own size, centred under B', 'The card keeps its width and is centred on B.', 'nothing beyond the centring; a column of things under B has ragged left edges.'],
    ],
  ) +
  question(
    2,
    '“Below B”, but something is already there',
    'A photo is proposed below B. Photo C already sits under B.',
    q2(),
    [
      ['The first free place going down', 'It keeps to B’s column and goes under whatever is in the way.', 'a scan downward; the new thing can end far from B when a lot sits under it.'],
      ['Right under B anyway, overlapping', 'It goes exactly where “below” says and lies on top of C. You see it and move it.', 'nothing; the coarse rule.'],
      ['The nearest free place to the one asked for', 'It goes to the closest clear spot in any direction. Here that is up beside B, on its left, which is not below it at all.', 'a search in every direction; the place can surprise.'],
    ],
  ) +
  question(
    3,
    '“Beside B”, but the right side is taken',
    'With room to the right, “beside” puts the new photo to the right of B with the top edges in line. Here photo C is already there.',
    q3(),
    [
      ['Further right, until it is clear', 'It stays on B’s right and steps past C.', 'a scan to the right; it can end far from B in a long row.'],
      ['The other side', 'Right first; if that is taken, the left; if both are taken, below.', 'three tries in a fixed order.'],
      ['Right beside B anyway, overlapping', 'It goes where “beside” says and lies on top of C. You see it and move it.', 'nothing; the coarse rule.'],
    ],
  )

const page2 =
  HEAD +
  question(
    4,
    '“In the frame Sleeves”, with no place given',
    'A freeform frame with four photos, a gap at the top right and room along the bottom.',
    q4(),
    [
      ['The first gap, reading from the top', 'It fills the first place it fits, looking left to right and top to bottom. Here that is the top right.', 'a scan of the frame; new things appear in the middle of what you arranged.'],
      ['After the last thing', 'It goes to the right of the last item in reading order, or starts a new row when there is no room.', 'the reading order of Slice 4, used again.'],
      ['Always a new row at the bottom', 'It starts below everything in the frame, at the left.', 'least of the three; the frame fills downward and you resize it.'],
    ],
    '<p class="intro" style="margin:10px 0 0;font-size:12.5px">In all three, a frame with no room left keeps its height and the new item runs past the bottom edge, as you chose for layout frames.</p>',
  ) +
  question(
    5,
    '“Wherever it fits”, with no frame or item named',
    'The agent names nothing to put it near. The dotted box is the part of the board on your screen.',
    q5(),
    [
      ['In front of you', 'The clear spot nearest the middle of what you are looking at.', 'a search inside the view; the place depends on where you happened to be looking, and lands among your things.'],
      ['To the right of everything', 'Clear of the whole board, level with its top. The proposals list takes you to it.', 'the board’s outline, and a jump to the item from the list.'],
      ['Below everything', 'Clear of the whole board, at its left edge.', 'the same as B, downward.'],
    ],
  ) +
  question(
    6,
    'Three new cards, all “below B”, in one proposal',
    'The agent proposes three text cards and says “below B” for each.',
    q6(),
    [
      ['Stacked downward, in the order given', 'Each goes under the one before.', 'placing each item against the ones already placed in the same proposal.'],
      ['In a row under B, left to right', 'The first goes under B, the others to its right.', 'the same, sideways; a long list runs far to the right.'],
    ],
  )

fs.writeFileSync(path.join(outDir, 'placement-questions-1.html'), page1 + TAIL)
fs.writeFileSync(path.join(outDir, 'placement-questions-2.html'), page2 + TAIL)
console.log('written')
