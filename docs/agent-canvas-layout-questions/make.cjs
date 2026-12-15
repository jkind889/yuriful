// Draws the layout questions of Slice 8 (spec section 16, item 7, and the two rules decision D9 added).
// Every position is worked out by a small version of each candidate rule, so the drawings are true.
// Usage: node make.cjs <out dir>   (writes layout-questions-1.html and layout-questions-2.html there)
//
// The owner's picks, 8 December 2026 (spec section 9.1): 1 A, 2 A, 3 B, 4 A, 5 B, 6 A, 7 B.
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

const PAD = 8
const FY = 20

// ---------- Q1: a tilted photo joins a layout frame
function q1() {
  const fx = 14, fw = 200, cols = 3, gap = 6
  const colW = (fw - 2 * PAD - gap * (cols - 1)) / cols
  const asp = [0.8, 1.3, 1.0, 1.4, 0.75, 1.2]
  const T = 3, ang = -12, rad = (12 * Math.PI) / 180
  const figs = []
  { // A: keeps its tilt, its place is the box around the tilted shape
    const w = colW / (Math.cos(rad) + Math.sin(rad) / asp[T])
    const h = w / asp[T]
    const bh = w * Math.sin(rad) + h * Math.cos(rad)
    const m = masonry(asp.map((a, i) => (i === T ? { h: bh } : { a })), cols, fx + PAD, FY + PAD, colW, gap)
    let s = fr(fx, FY, fw, m.height + 2 * PAD, 'Sleeves', 'masonry')
    m.pos.forEach((p, i) => {
      s += i === T ? hole(p.x, p.y, p.w, p.h) + im(p.x + (p.w - w) / 2, p.y + (p.h - h) / 2, w, h, i, { angle: ang }) : im(p.x, p.y, p.w, p.h, i)
    })
    figs.push({ s, h: FY + m.height + 2 * PAD + 10 })
  }
  { // B: straightened on joining
    const m = masonry(asp.map((a) => ({ a })), cols, fx + PAD, FY + PAD, colW, gap)
    let s = fr(fx, FY, fw, m.height + 2 * PAD, 'Sleeves', 'masonry')
    m.pos.forEach((p, i) => (s += im(p.x, p.y, p.w, p.h, i, { sel: i === T })))
    figs.push({ s, h: FY + m.height + 2 * PAD + 10 })
  }
  { // C: does not join, stays loose on top
    const rest = asp.map((a, i) => ({ a, i })).filter((o) => o.i !== T)
    const m = masonry(rest, cols, fx + PAD, FY + PAD, colW, gap)
    let s = fr(fx, FY, fw, m.height + 2 * PAD, 'Sleeves', 'masonry')
    m.pos.forEach((p, k) => (s += im(p.x, p.y, p.w, p.h, rest[k].i)))
    s += im(fx + 70, FY + 84, 84, 60, T, { angle: ang })
    figs.push({ s, h: FY + Math.max(m.height + 2 * PAD, 160) + 10 })
  }
  return figs
}

// ---------- Q2: a text card wider than a column
function q2() {
  const fx = 14, fw = 200, cols = 3, gap = 6
  const colW = (fw - 2 * PAD - gap * (cols - 1)) / cols
  const base = [{ a: 0.8, i: 0 }, { a: 1.3, i: 1 }, { text: true }, { a: 1.0, i: 2 }, { a: 0.75, i: 3 }, { a: 1.2, i: 4 }]
  const natW = 150, natLines = 3, lh = 7
  const natH = natLines * lh + 6
  const make = (card) => {
    const m = masonry(base.map((o) => (o.text ? card : { a: o.a })), cols, fx + PAD, FY + PAD, colW, gap)
    let s = fr(fx, FY, fw, m.height + 2 * PAD, 'Sleeves', 'masonry')
    m.pos.forEach((p, k) => (s += base[k].text ? tx(p.x, p.y, p.w, p.h, card.n, card.lh, { sel: true }) : im(p.x, p.y, p.w, p.h, base[k].i)))
    return { s, h: FY + m.height + 2 * PAD + 10 }
  }
  const linesAt = (w) => Math.ceil((natLines - 0.4) * (natW - 12) / (w - 12))
  const nA = linesAt(colW)
  const wC = colW * 2 + gap
  const nC = linesAt(wC)
  const k = colW / natW
  return [
    make({ h: nA * lh + 6, n: nA, lh }),
    make({ h: natH * k, n: natLines, lh: lh * k }),
    make({ span: 2, h: nC * lh + 6, n: nC, lh }),
  ]
}

// ---------- Q3: the frame's height as its contents grow
function q3() {
  const fx = 40, fw = 96, gap = 6
  const inner = fw - 2 * PAD
  const items = [{ a: 1.8, i: 0 }, { a: 1.3, i: 1 }, { text: true, h: 24 }, { a: 1.5, i: 2 }]
  const ys = []
  let y = FY + PAD
  for (const it of items) { const h = it.text ? it.h : inner / it.a; ys.push({ y, h }); y += h + gap }
  const setH = ys[2].y + ys[2].h + PAD - FY
  const grownH = ys[3].y + ys[3].h + PAD - FY
  const loose = { x: fx + 44, y: FY + setH + 12, w: 78, h: 46, i: 5 }
  const stack = () => items.map((it, k) => (it.text ? tx(fx + PAD, ys[k].y, inner, ys[k].h, 2, 7) : im(fx + PAD, ys[k].y, inner, ys[k].h, it.i, { sel: k === 3 }))).join('')
  const setLine = `<line x1="${fx - 8}" y1="${r(FY + setH)}" x2="${fx + fw + 8}" y2="${r(FY + setH)}" stroke="var(--muted-foreground)" stroke-width="1" stroke-dasharray="2 3"/>` + note(fx + fw + 6, FY + setH - 4, 'the height you set')
  const figs = []
  // A: grows to fit, shrinks back; what sits below is covered
  figs.push({ s: fr(fx, FY, fw, grownH, 'Pressing', 'column') + setLine + im(loose.x, loose.y, loose.w, loose.h, loose.i) + stack(), h: FY + grownH + 14 })
  // B: keeps the height you set; contents run past the bottom edge
  figs.push({ s: fr(fx, FY, fw, setH, 'Pressing', 'column') + im(loose.x, loose.y, loose.w, loose.h, loose.i) + stack(), h: FY + grownH + 14 })
  // C: grows and pushes what sits below
  const pushedY = FY + grownH + 12
  const arrow = `<path d="M${loose.x + loose.w + 8} ${r(loose.y + 8)} L${loose.x + loose.w + 8} ${r(pushedY + 20)}" stroke="var(--primary)" stroke-width="1.5" fill="none"/><path d="M${loose.x + loose.w + 4} ${r(pushedY + 15)} l4 6 l4 -6 z" fill="var(--primary)"/>`
  figs.push({ s: fr(fx, FY, fw, grownH, 'Pressing', 'column') + setLine + hole(loose.x, loose.y, loose.w, loose.h) + stack() + im(loose.x, pushedY, loose.w, loose.h, loose.i) + arrow, h: pushedY + loose.h + 10 })
  return figs
}

// ---------- Q4: dragging from one layout frame into another
function q4() {
  const gap = 5, cols = 2, fw = 100
  const colW = (fw - 2 * PAD - gap) / cols
  const lx = 8, rx = 120
  const left = [{ a: 0.8, i: 0 }, { a: 1.3, i: 1 }, { a: 1.0, i: 2 }, { a: 1.2, i: 3 }]
  const right = [{ a: 1.1, i: 4 }, { a: 0.7, i: 5 }, { a: 1.4, i: 6 }, { a: 0.9, i: 7 }]
  const drag = left[1]
  const lay = (list, x) => masonry(list, cols, x + PAD, FY + PAD, colW, gap)
  const draw = (list, m, x, name) => {
    let s = fr(x, FY, fw, m.height + 2 * PAD, name, 'masonry')
    m.pos.forEach((p, k) => (s += list[k].slot ? slot(p.x, p.y, p.w, p.h) : list[k].hole ? hole(p.x, p.y, p.w, p.h) : im(p.x, p.y, p.w, p.h, list[k].i)))
    return s
  }
  const rPlain = lay(right, rx)
  const over = rPlain.pos[2] // the pointer is over G, the third item
  const px = over.x + over.w * 0.45, py = over.y + over.h * 0.35
  const held = (x, y) => im(x - 6, y - 4, colW * 0.8, (colW * 0.8) / drag.a, drag.i, { ghost: 0.6 }) + cursor(x, y)
  const figs = []
  { // A: live, both frames rearrange as you drag
    const l = left.filter((o) => o !== drag)
    const rr = [right[0], right[1], { a: drag.a, slot: true }, right[2], right[3]]
    const lm = lay(l, lx), rm = lay(rr, rx)
    figs.push({ s: draw(l, lm, lx, 'Sleeves') + draw(rr, rm, rx, 'Inner') + held(rm.pos[2].x + 22, rm.pos[2].y + 16), h: FY + Math.max(lm.height, rm.height) + 2 * PAD + 10 })
  }
  { // B: an insertion line, nothing moves until you drop
    const l = left.map((o) => (o === drag ? { a: o.a, hole: true } : o))
    const lm = lay(l, lx)
    const line = `<line x1="${r(over.x - 1)}" y1="${r(over.y - gap / 2)}" x2="${r(over.x + over.w + 1)}" y2="${r(over.y - gap / 2)}" stroke="var(--primary)" stroke-width="3" stroke-linecap="round"/>`
    figs.push({ s: draw(l, lm, lx, 'Sleeves') + draw(right, rPlain, rx, 'Inner') + line + held(px, py), h: FY + Math.max(lm.height, rPlain.height) + 2 * PAD + 10 })
  }
  { // C: lands at the end, wherever the pointer is
    const l = left.map((o) => (o === drag ? { a: o.a, hole: true } : o))
    const rr = [...right, { a: drag.a, slot: true }]
    const lm = lay(l, lx), rm = lay(rr, rx)
    figs.push({ s: draw(l, lm, lx, 'Sleeves') + draw(rr, rm, rx, 'Inner') + held(px, py), h: FY + Math.max(lm.height, rm.height) + 2 * PAD + 10 })
  }
  return figs
}

// ---------- Q5: justified rows: where a row breaks, and the last row
const JA = [1.5, 0.75, 1.33, 1.0, 1.78, 0.8, 1.5]
function q5() {
  const fx = 14, fw = 200, gap = 5, target = 50
  const W = fw - 2 * PAD
  const g = rowsGreedy(JA, W, gap, target)
  const make = (rows, heights) => {
    const m = placeRows(rows, JA, fx + PAD, FY + PAD, W, gap, heights)
    let s = fr(fx, FY, fw, m.height + 2 * PAD, 'Tour photos', 'justified rows')
    m.pos.forEach((p, i) => (s += im(p.x, p.y, p.w, p.h, i)))
    return { s, h: FY + m.height + 2 * PAD + 10 }
  }
  const rowsAll = [...g.rows, g.last]
  const hRagged = rowsAll.map((row, k) => (k === rowsAll.length - 1 ? target : undefined))
  return [make(rowsAll, hRagged), make(rowsAll), make(rowsBalanced(JA, W, gap, target))]
}

// ---------- Q6: a text card in a justified frame
function q6() {
  const fx = 14, fw = 200, gap = 5, target = 50
  const W = fw - 2 * PAD
  const natW = 100, natN = 4, lh = 8
  const natH = natN * lh + 6
  const imgs = [1.5, 0.75, 1.33, 1.0, 1.78, 0.8]
  const figs = []
  { // A: a tile like an image, scaled with its row
    const asp = [...imgs.slice(0, 3), natW / natH, ...imgs.slice(3)]
    const g = rowsGreedy(asp, W, gap, target)
    const rows = g.last.length ? [...g.rows, g.last] : g.rows
    const heights = rows.map((row, k) => (g.last.length && k === rows.length - 1 ? target : undefined))
    const m = placeRows(rows, asp, fx + PAD, FY + PAD, W, gap, heights)
    let s = fr(fx, FY, fw, m.height + 2 * PAD, 'Tour photos', 'justified rows')
    m.pos.forEach((p, i) => (s += i === 3 ? tx(p.x, p.y, p.w, p.h, natN, (lh * p.h) / natH, { sel: true }) : im(p.x, p.y, p.w, p.h, i < 3 ? i : i - 1)))
    figs.push({ s, h: FY + m.height + 2 * PAD + 10 })
  }
  { // B: a whole row to itself, at the frame's width
    const n = Math.ceil((natN - 0.4) * (natW - 12) / (W - 12))
    const h = n * lh + 6
    const top = placeRows(rowsGreedy(imgs.slice(0, 3), W, gap, target).rows, imgs.slice(0, 3), fx + PAD, FY + PAD, W, gap)
    const cardY = FY + PAD + top.height + gap
    const restAsp = imgs.slice(3)
    const gr = rowsGreedy(restAsp, W, gap, target)
    const rows = gr.last.length ? [...gr.rows, gr.last] : gr.rows
    const bottom = placeRows(rows, restAsp, fx + PAD, cardY + h + gap, W, gap, rows.map((row, k) => (gr.last.length && k === rows.length - 1 ? target : undefined)))
    const total = top.height + gap + h + gap + bottom.height
    let s = fr(fx, FY, fw, total + 2 * PAD, 'Tour photos', 'justified rows')
    top.pos.forEach((p, i) => (s += im(p.x, p.y, p.w, p.h, i)))
    s += tx(fx + PAD, cardY, W, h, n, lh, { sel: true })
    bottom.pos.forEach((p, i) => (s += im(p.x, p.y, p.w, p.h, i + 3)))
    figs.push({ s, h: FY + total + 2 * PAD + 10 })
  }
  { // C: does not join, stays loose on top
    const g = rowsGreedy(imgs, W, gap, target)
    const rows = g.last.length ? [...g.rows, g.last] : g.rows
    const m = placeRows(rows, imgs, fx + PAD, FY + PAD, W, gap, rows.map((row, k) => (g.last.length && k === rows.length - 1 ? target : undefined)))
    let s = fr(fx, FY, fw, m.height + 2 * PAD, 'Tour photos', 'justified rows')
    m.pos.forEach((p, i) => (s += im(p.x, p.y, p.w, p.h, i)))
    s += tx(fx + 70, FY + 40, natW, natH, natN, lh, { sel: true })
    figs.push({ s, h: FY + m.height + 2 * PAD + 10 })
  }
  return figs
}

// ---------- Q7: resizing one item inside a layout frame
function q7() {
  const fx = 14, fw = 200, cols = 3, gap = 6
  const colW = (fw - 2 * PAD - gap * (cols - 1)) / cols
  const asp = [0.8, 1.3, 1.0, 1.4, 0.75, 1.2]
  const S = 1
  const figs = []
  { // A: no size handles; the layout sets the size
    const m = masonry(asp.map((a) => ({ a })), cols, fx + PAD, FY + PAD, colW, gap)
    let s = fr(fx, FY, fw, m.height + 2 * PAD, 'Sleeves', 'masonry')
    m.pos.forEach((p, i) => (s += im(p.x, p.y, p.w, p.h, i)))
    const p = m.pos[S]
    s += `<rect x="${r(p.x)}" y="${r(p.y)}" width="${r(p.w)}" height="${r(p.h)}" fill="none" stroke="var(--primary)" stroke-width="1.5"/>`
    figs.push({ s, h: FY + m.height + 2 * PAD + 10 })
  }
  { // B: dragging a side handle makes it span two columns
    const m = masonry(asp.map((a, i) => (i === S ? { a, span: 2 } : { a })), cols, fx + PAD, FY + PAD, colW, gap)
    let s = fr(fx, FY, fw, m.height + 2 * PAD, 'Sleeves', 'masonry')
    m.pos.forEach((p, i) => (s += im(p.x, p.y, p.w, p.h, i)))
    const p = m.pos[S]
    s += handles(p.x, p.y, p.w, p.h)
    figs.push({ s, h: FY + m.height + 2 * PAD + 10 })
  }
  { // C: resizing takes it out of the layout
    const rest = asp.map((a, i) => ({ a, i })).filter((o) => o.i !== S)
    const m = masonry(rest, cols, fx + PAD, FY + PAD, colW, gap)
    let s = fr(fx, FY, fw, m.height + 2 * PAD, 'Sleeves', 'masonry')
    m.pos.forEach((p, k) => (s += im(p.x, p.y, p.w, p.h, rest[k].i)))
    const w = 92, h = w / asp[S]
    s += im(fx + 84, FY + 78, w, h, S) + handles(fx + 84, FY + 78, w, h)
    figs.push({ s, h: FY + Math.max(m.height + 2 * PAD, 78 + h + 10) + 10 })
  }
  return figs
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
.row{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;align-items:start}
figure{margin:0}
svg{width:100%;height:auto;display:block;background:var(--secondary);border-radius:var(--radius)}
svg text{font-family:var(--font-sans)}
figcaption{font-size:12.5px;line-height:1.42;margin-top:6px}
figcaption b{display:block}
.adds{display:block;color:var(--muted-foreground)}
@media (max-width:520px){.row{grid-template-columns:1fr}}
</style></head><body>`

const page1 =
  CSS +
  question(
    1,
    'A tilted photo is dragged into a layout frame',
    'Photo D is tilted 12°. You drag it into a masonry frame of three columns.',
    q1(),
    [
      ['Keeps its tilt', 'It gets a place the size of the box around its tilted shape, so it is drawn a little smaller than its neighbours.', 'the box sum for every layout; a tilted item never quite lines up.'],
      ['Straightened on joining', 'The tilt is set to zero as it takes its place. Undo brings the tilt back; dragging it out again does not.', 'one step in the join; the tilt is lost unless you undo.'],
      ['Does not join', 'A tilted item stays loose on top of the frame, where you dropped it, as anything does on a freeform frame.', 'a refusal, and a way to tell why it did not snap in.'],
    ],
  ) +
  question(
    2,
    'A text card wider than a column',
    'A text card 150 wide with three lines is dragged into columns 57 wide. (A photo is simply scaled to the column; the question is only about text.)',
    q2(),
    [
      ['Re-wrapped to the column', 'Same letter size, more lines, a taller card.', 'setting the card’s width on joining; the width stays when it leaves.'],
      ['Scaled down whole', 'Same line breaks, smaller letters.', 'a scale on text cards, which they do not have today; small columns make words unreadable.'],
      ['Spans two columns', 'It keeps more of its width by taking two columns, re-wrapped to fit them.', 'spans in masonry and grid: the placement rule, the reorder rule and a setting per item.'],
    ],
  ) +
  question(
    3,
    'The frame’s height when its contents outgrow it',
    'A column frame you sized to hold three things. A fourth, C, is added. A loose photo, F, sits just below the frame.',
    q3(),
    [
      ['Grows to fit, and shrinks back', 'The frame’s bottom follows its contents both ways. What sits below is covered; it is not moved.', 'the frame’s height stops being yours to drag while layout is on.'],
      ['Keeps the height you set', 'Contents run past the bottom edge, since a frame clips nothing. You resize the frame yourself.', 'nothing; a full frame looks overfull until you resize it.'],
      ['Grows and pushes what is below', 'Whatever sits under the frame moves down to stay clear.', 'a rule that moves things you did not touch, which nothing on the canvas does today, with its own grid (what counts as below, frames below, locked items).'],
    ],
    '<p class="extra"><b>D. Grows, never shrinks by itself.</b> Drawn the same as A when something is added; when something leaves, the frame keeps its height until you change it. <span class="adds">Adds: the same as A, less the shrink.</span></p>',
  ) +
  question(
    4,
    'Dragging from one layout frame into another',
    'You drag photo B out of “Sleeves” and hold it over photo G in “Inner”. Each drawing is the moment before you let go.',
    q4(),
    [
      ['Things make room as you drag', 'Both frames rearrange under the pointer: “Sleeves” closes up, “Inner” opens the place B will take.', 'rearranging on every pointer move, in two frames at once; in masonry the place can hop between columns as you move.'],
      ['A line shows the place', 'Nothing moves until you drop. A line marks where B will go; “Sleeves” keeps B’s gap until then.', 'the line and its position rule; you see the result only on drop.'],
      ['Lands at the end', 'B always goes last in the frame you drop it in, wherever the pointer is. You reorder it afterwards.', 'least of the three; putting something in the middle takes two drags.'],
    ],
  )

const page2 =
  CSS +
  question(
    5,
    'Justified rows: where a row breaks, and the last row',
    'Seven photos of mixed shapes in a frame set to rows about 50 tall.',
    q5(),
    [
      ['Fill each row in turn; last row left short', 'A row closes when it is full. The leftover photo keeps the row height and sits at the left.', 'the simplest rule; adding a photo at the end never moves the rows above.'],
      ['Fill each row in turn; last row stretched', 'The leftover is scaled until it fills the width too.', 'nothing more to build; a single leftover photo becomes very large, and shrinks again when a second joins it.'],
      ['Balanced rows', 'The breaks are chosen so every row is full and as close to the height as possible. Here that is two rows, both shorter.', 'a search over the breaks; adding one photo at the end can change every row above it.'],
    ],
  ) +
  question(
    6,
    'A text card dropped into a justified frame',
    'A four-line text card is dropped between photos C and D.',
    q6(),
    [
      ['A tile like a photo', 'It keeps its shape and is scaled with its row, so its letters grow or shrink with the row height.', 'a scale on text cards, which they do not have today.'],
      ['A row to itself', 'It takes the frame’s full width, re-wrapped, at its own letter size, and works as a heading between rows. The row before it ends there.', 'a second kind of row, and the last-row rule of question 5 applying before every card.'],
      ['Does not join', 'Text stays loose on top of a justified frame, where you dropped it.', 'a refusal; captions still travel with their photo (rule 60).'],
    ],
  ) +
  question(
    7,
    'Resizing one thing inside a layout frame',
    'You select photo B in a masonry frame and want it bigger.',
    q7(),
    [
      ['No size handles', 'Inside a layout frame the layout sets every size. To make things bigger you widen the frame or choose fewer columns.', 'hiding the handles; nothing else.'],
      ['Drag a side handle to span two columns', 'B takes two columns and the rest flow round it.', 'spans in masonry and grid: placement, reorder and a setting per item. The same work as answer C of question 2.'],
      ['Resizing takes it out of the layout', 'B becomes loose on top of the frame at its new size; the others close up.', 'a silent leave from the layout, and a way to put it back.'],
    ],
  )

fs.writeFileSync(path.join(outDir, 'layout-questions-1.html'), page1 + '</body></html>')
fs.writeFileSync(path.join(outDir, 'layout-questions-2.html'), page2 + '</body></html>')
console.log('written')
