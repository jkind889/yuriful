// Draws the reading-order examples: each frame once per distinct order the candidate rules give.
const fs = require('fs')
const path = require('path')

// ---- cards -------------------------------------------------------------------------------
const P = (id, x, y, w, h, tint = 1) => ({ id, kind: 'photo', x, y, w, h, tint })
const N = (id, x, y, w, h) => ({ id, kind: 'note', x, y, w, h })
const C = (id, of, x, y, w, h) => ({ id, kind: 'caption', captionOf: of, x, y, w, h })

const round1 = [
  {
    title: 'Three sleeve photos in a row, each with its caption attached',
    w: 700, h: 240,
    cards: [P('A', 20, 20, 200, 150, 1), P('B', 250, 20, 200, 150, 2), P('C', 480, 20, 200, 150, 3),
      C('cap A', 'A', 20, 176, 200, 34), C('cap B', 'B', 250, 176, 200, 34), C('cap C', 'C', 480, 176, 200, 34)],
  },
  {
    title: 'Three photos, a loose note under each, the three stacks set well apart',
    w: 760, h: 260,
    cards: [P('A', 20, 20, 200, 150, 1), P('B', 280, 20, 200, 150, 2), P('C', 540, 20, 200, 150, 3),
      N('note a', 20, 194, 200, 46), N('note b', 280, 194, 200, 46), N('note c', 540, 194, 200, 46)],
  },
  {
    title: 'The same, but the photos packed tight and the notes set well below',
    w: 660, h: 280,
    cards: [P('A', 20, 20, 200, 150, 1), P('B', 230, 20, 200, 150, 2), P('C', 440, 20, 200, 150, 3),
      N('note a', 20, 210, 200, 46), N('note b', 230, 210, 200, 46), N('note c', 440, 210, 200, 46)],
  },
  {
    title: 'A three-by-three grid of photos, evenly spaced',
    w: 530, h: 410,
    cards: [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => P(String(r * 3 + c + 1), 20 + c * 170, 20 + r * 130, 150, 110, ((r + c) % 4) + 1))),
  },
  {
    title: 'Two columns of notes of uneven heights',
    w: 520, h: 400,
    cards: [N('L1', 20, 20, 200, 100), N('L2', 20, 136, 200, 144), N('L3', 20, 296, 200, 84),
      N('R1', 300, 20, 200, 180), N('R2', 300, 216, 200, 164)],
  },
  {
    title: 'Two columns of notes whose rows line up, with a wide gutter between them',
    w: 520, h: 350,
    cards: [N('L1', 20, 20, 180, 90), N('L2', 20, 130, 180, 90), N('L3', 20, 240, 180, 90),
      N('R1', 320, 20, 180, 90), N('R2', 320, 130, 180, 90), N('R3', 320, 240, 180, 90)],
  },
  {
    title: 'A title across the top, a column of photos and a column of notes below',
    w: 520, h: 460,
    cards: [N('title', 20, 20, 480, 40), P('P1', 20, 120, 200, 150, 1), P('P2', 20, 290, 200, 150, 3),
      N('n1', 280, 120, 220, 80), N('n2', 280, 220, 220, 100), N('n3', 280, 340, 220, 100)],
  },
  {
    title: 'One large image with three small notes stacked beside it',
    w: 680, h: 440,
    cards: [P('hero', 20, 20, 400, 400, 2), N('n1', 460, 20, 200, 110), N('n2', 460, 150, 200, 120), N('n3', 460, 290, 200, 130)],
  },
  {
    title: 'A collage: photos overlapping, with a note laid on one of them',
    w: 560, h: 360,
    cards: [P('A', 20, 20, 200, 150, 1), P('B', 180, 50, 200, 150, 2), P('C', 350, 30, 190, 140, 3),
      P('D', 60, 140, 220, 160, 4), P('E', 320, 190, 200, 150, 1), N('note', 400, 80, 120, 60)],
  },
  {
    title: 'A heading, a row of photos, a paragraph under them, and a note far off to the right',
    w: 860, h: 370,
    cards: [N('heading', 20, 20, 300, 40), P('P1', 20, 90, 180, 150, 1), P('P2', 220, 90, 180, 150, 2), P('P3', 420, 90, 180, 150, 3),
      N('paragraph', 20, 270, 580, 80), N('side note', 690, 140, 150, 80)],
  },
]

const ex7 = (gutter) => ({
  w: 300 + gutter + 160, h: 460,
  cards: [N('title', 20, 20, 260 + gutter + 160, 40), P('P1', 20, 120, 200, 150, 1), P('P2', 20, 290, 200, 150, 3),
    N('n1', 220 + gutter, 120, 220, 80), N('n2', 220 + gutter, 220, 220, 100), N('n3', 220 + gutter, 340, 220, 100)],
})
const round2 = [
  { title: 'Frame 7 again, with the notes close beside the photos', ...ex7(30) },
  { title: 'The same, with the notes twice as far away as in frame 7', ...ex7(120) },
  { title: 'The same, with the notes far across the frame', ...ex7(240) },
  {
    title: 'A column of photos and a column of notes, one note level with each photo, a wide gutter between',
    w: 560, h: 350,
    cards: [P('P1', 20, 20, 180, 90, 1), P('P2', 20, 130, 180, 90, 2), P('P3', 20, 240, 180, 90, 3),
      N('n1', 360, 20, 180, 90), N('n2', 360, 130, 180, 90), N('n3', 360, 240, 180, 90)],
  },
  {
    title: 'Notes on the left, photos on the right',
    w: 500, h: 360,
    cards: [N('n1', 20, 20, 200, 90), N('n2', 20, 190, 200, 110), P('P1', 260, 20, 220, 150, 2), P('P2', 260, 190, 220, 150, 4)],
  },
  {
    title: 'A note between two photos, nearer the right one',
    w: 700, h: 190,
    cards: [P('P1', 20, 20, 200, 150, 1), N('note', 290, 50, 150, 80), P('P2', 480, 20, 200, 150, 3)],
  },
  {
    title: 'Two photos, each with a note beside it and a note under it',
    w: 520, h: 500,
    cards: [P('P1', 20, 20, 220, 150, 1), N('beside 1', 270, 20, 230, 90), N('under 1', 20, 186, 220, 44),
      P('P2', 20, 270, 220, 150, 3), N('beside 2', 270, 270, 230, 90), N('under 2', 20, 436, 220, 44)],
  },
  {
    title: 'A looser board: photos of different sizes, small labels by three of them, one long note on its own',
    w: 860, h: 520,
    cards: [P('A', 30, 30, 260, 190, 1), N('label A', 30, 232, 200, 36), P('B', 340, 60, 170, 230, 2), N('label B', 524, 70, 130, 60),
      P('C', 690, 30, 140, 140, 3), P('D', 60, 310, 200, 170, 4), N('label D', 274, 420, 150, 50), N('long note', 520, 330, 300, 160)],
  },
]

// ---- the candidate rules -----------------------------------------------------------------
const box = (c) => ({ left: c.x, top: c.y, right: c.x + c.w, bottom: c.y + c.h })
const union = (a, b) => ({ left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) })

/** Blocks: each card alone, or an image with what belongs to it. `pair` also ties a loose note to the photo it sits directly under. */
/** Rows over single cards, used to order the cards inside one tied block. */
const within = (cards, ids) => rows(ids.map((id) => ({ ids: [id], box: box(cards.find((c) => c.id === id)) }))).flatMap((b) => b.ids)

function blocksOf(cards, { captions, pair, near }) {
  const blocks = new Map(cards.filter((c) => c.kind !== 'caption' || !captions).map((c) => [c.id, { ids: [c.id], box: box(c) }]))
  if (captions) for (const c of cards) if (c.kind === 'caption') { const b = blocks.get(c.captionOf); b.ids.push(c.id); b.box = union(b.box, box(c)) }
  if (pair) {
    for (const n of cards.filter((c) => c.kind === 'note')) {
      let best = null
      for (const p of cards.filter((c) => c.kind === 'photo')) {
        const gap = n.y - (p.y + p.h)
        const overlap = Math.min(n.x + n.w, p.x + p.w) - Math.max(n.x, p.x)
        if (gap < 0 || gap > 48 || overlap < 0.5 * Math.min(n.w, p.w) || n.w > 1.25 * p.w) continue
        if (!best || gap < best.gap) best = { p, gap }
      }
      if (best && blocks.has(best.p.id) && blocks.get(best.p.id).ids.length === 1) {
        const b = blocks.get(best.p.id); b.ids.push(n.id); b.box = union(b.box, box(n)); blocks.delete(n.id)
      }
    }
  }
  if (near) {
    const span = (a0, a1, b0, b1) => Math.min(a1, b1) - Math.max(a0, b0)
    for (const n of cards.filter((c) => c.kind === 'note')) {
      let best = null
      for (const p of cards.filter((c) => c.kind === 'photo')) {
        const reach = 0.5 * Math.min(p.w, p.h)
        const overX = span(n.x, n.x + n.w, p.x, p.x + p.w); const overY = span(n.y, n.y + n.h, p.y, p.y + p.h)
        const gapY = Math.max(n.y - (p.y + p.h), p.y - (n.y + n.h)); const gapX = Math.max(n.x - (p.x + p.w), p.x - (n.x + n.w))
        const stacked = overX >= 0.5 * Math.min(n.w, p.w) && gapY >= 0 && gapY <= reach && n.w <= 1.25 * p.w
        const beside = overY >= 0.5 * Math.min(n.h, p.h) && gapX >= 0 && gapX <= reach && n.h <= 1.25 * p.h
        const onTop = overX > 0 && overY > 0
        if (!stacked && !beside && !onTop) continue
        const gap = onTop ? -1 : stacked ? gapY : gapX; const over = onTop ? overX * overY : stacked ? overX : overY
        if (!best || gap < best.gap || (gap === best.gap && over > best.over)) best = { p, gap, over }
      }
      if (best) { const b = blocks.get(best.p.id); b.ids.push(n.id); b.box = union(b.box, box(n)); blocks.delete(n.id) }
    }
    for (const b of blocks.values()) if (b.ids.length > 1) b.ids = within(cards, b.ids)
  }
  return [...blocks.values()]
}

/** Rows: the highest block starts a row; blocks whose middle is level with it join; left to right. */
function rows(blocks) {
  let rest = blocks.slice(); const out = []
  while (rest.length) {
    rest.sort((a, b) => a.box.top - b.box.top || a.box.left - b.box.left)
    const seed = rest[0]
    const inRow = rest.filter((b) => { const mid = (b.box.top + b.box.bottom) / 2; return b === seed || (mid >= seed.box.top && mid <= seed.box.bottom) })
    inRow.sort((a, b) => a.box.left - b.box.left || a.box.top - b.box.top)
    out.push(...inRow); rest = rest.filter((b) => !inRow.includes(b))
  }
  return out
}

/** Clear gaps along one axis: strips no block touches, between the first and last block. */
function gaps(blocks, lo, hi) {
  const spans = blocks.map((b) => [b.box[lo], b.box[hi]]).sort((a, b) => a[0] - b[0])
  const found = []; let reach = spans[0][1]
  for (const [s, e] of spans.slice(1)) { if (s - reach >= 1) found.push({ at: (s + reach) / 2, size: s - reach }); reach = Math.max(reach, e) }
  return found
}

/** By gaps: split at the widest clear gap; down the page only when clearly wider than any gap across. */
function byGaps(blocks) {
  if (blocks.length <= 1) return blocks
  const across = gaps(blocks, 'top', 'bottom'); const down = gaps(blocks, 'left', 'right')
  const widest = (g) => Math.max(0, ...g.map((x) => x.size))
  const A = widest(across); const D = widest(down)
  if (!A && !D) return rows(blocks)
  const columns = D >= 1.5 * A
  const cuts = (columns ? down : across).filter((g) => g.size >= 0.5 * (columns ? D : A)).map((g) => g.at).sort((a, b) => a - b)
  const key = columns ? 'left' : 'top'
  const parts = Array.from({ length: cuts.length + 1 }, () => [])
  for (const b of blocks) parts[cuts.filter((c) => c < b.box[key]).length].push(b)
  return parts.flatMap(byGaps)
}

const RULES = [
  { key: 'rows', name: 'Rows', run: (cards) => rows(blocksOf(cards, { captions: false, pair: false })) },
  { key: 'rows-pair', name: 'Rows, notes tied to photos', run: (cards) => rows(blocksOf(cards, { captions: true, pair: true })) },
  { key: 'gaps', name: 'By gaps', run: (cards) => byGaps(blocksOf(cards, { captions: true, pair: false })) },
  { key: 'gaps-pair', name: 'By gaps, notes tied to photos', run: (cards) => byGaps(blocksOf(cards, { captions: true, pair: true })) },
]
const R2 = [
  { key: 'rows-pair', name: 'Rows, notes under photos', run: RULES[1].run },
  { key: 'gaps-pair', name: 'By gaps, notes under photos', run: RULES[3].run },
  { key: 'gaps', name: 'By gaps, notes with the photo they sit by', run: (cards) => byGaps(blocksOf(cards, { captions: true, near: true })) },
]
const ROUND = process.argv[2] === '2' ? 2 : 1
const examples = ROUND === 2 ? round2 : round1
const USE = ROUND === 2 ? R2 : RULES

// ---- drawing -----------------------------------------------------------------------------
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')

function draw(ex, order) {
  const s = ex.w / 330 // one screen pixel in board units, at the size the panel is shown
  const at = new Map(order.map((id, i) => [id, i + 1]))
  const centre = (c) => [c.x + c.w / 2, c.y + c.h / 2]
  const byId = new Map(ex.cards.map((c) => [c.id, c]))
  const badge = (c) => (c.kind === 'caption' ? [c.x + 13 * s, c.y + c.h / 2] : [c.x + 15 * s, c.y + 15 * s])
  let out = `<svg viewBox="0 0 ${ex.w} ${ex.h}" role="img" aria-label="${esc(order.join(', '))}">`
  out += `<rect class="frame" x="${s}" y="${s}" width="${ex.w - 2 * s}" height="${ex.h - 2 * s}" rx="${6 * s}" stroke-width="${s}"/>`
  for (const c of ex.cards) {
    const cls = c.kind === 'photo' ? `photo t${c.tint}` : c.kind
    out += `<rect class="${cls}" x="${c.x}" y="${c.y}" width="${c.w}" height="${c.h}" rx="${(c.kind === 'photo' ? 3 : 2) * s}" stroke-width="${s}"/>`
    if (c.kind === 'photo') {
      const m = Math.min(c.w, c.h)
      out += `<path class="glyph" d="M${c.x + c.w * 0.18} ${c.y + c.h * 0.8} l${m * 0.22} ${-m * 0.3} l${m * 0.14} ${m * 0.16} l${m * 0.2} ${-m * 0.34} l${m * 0.3} ${m * 0.48} z"/>`
      out += `<circle class="glyph" cx="${c.x + c.w * 0.76}" cy="${c.y + c.h * 0.26}" r="${m * 0.07}"/>`
    } else {
      const lines = Math.max(1, Math.min(5, Math.floor((c.h - 14 * s) / (11 * s))))
      for (let i = 0; i < lines; i++) {
        const x0 = c.x + (c.kind === 'caption' ? 30 : 34) * s
        const full = c.w - (c.kind === 'caption' ? 40 : 46) * s
        out += `<rect class="line" x="${x0}" y="${c.y + (c.h - lines * 11 * s) / 2 + i * 11 * s + 3 * s}" width="${Math.max(8 * s, full * (i === lines - 1 && lines > 1 ? 0.6 : 1))}" height="${4 * s}" rx="${2 * s}"/>`
      }
    }
  }
  const pts = order.map((id) => badge(byId.get(id)))
  out += `<polyline class="path" points="${pts.map((p) => p.join(',')).join(' ')}" stroke-width="${2 * s}"/>`
  for (const c of ex.cards) {
    const [bx, by] = badge(c)
    out += `<circle class="badge" cx="${bx}" cy="${by}" r="${10.5 * s}"/><text class="num" x="${bx}" y="${by}" font-size="${12 * s}" dy="${4.2 * s}">${at.get(c.id)}</text>`
  }
  return out + '</svg>'
}

let body = ''
const summary = []
examples.forEach((ex, i) => {
  const results = USE.map((r) => ({ rule: r, order: r.run(ex.cards).flatMap((b) => b.ids) }))
  const groups = []
  for (const r of results) {
    const g = groups.find((x) => x.order.join('|') === r.order.join('|'))
    if (g) g.rules.push(r.rule); else groups.push({ order: r.order, rules: [r.rule] })
  }
  summary.push({ n: i + 1, groups: groups.map((g) => ({ rules: g.rules.map((r) => r.key), order: g.order })) })
  body += `<section><h2><span class="n">${i + 1}</span>${esc(ex.title)}</h2>`
  body += groups.length === 1 ? `<p class="same">All ${USE.length === 4 ? 'four' : 'three'} rules read it the same way.</p>` : ''
  body += `<div class="panels k${groups.length}">`
  for (const g of groups) {
    body += `<figure>${draw(ex, g.order)}<figcaption>${g.rules.map((r) => `<span class="chip ${r.key}">${esc(r.name)}</span>`).join('')}<span class="order">${g.order.map(esc).join(' → ')}</span></figcaption></figure>`
  }
  body += '</div></section>'
})

const INTRO = ROUND === 2
  ? `<p class="lede">Eight more frames, around the one place your picks pulled two ways: a note beside a photo. Each is drawn once for every different result the three rules give.</p>
<ul class="key">
  <li><b>Rows, notes under photos</b>Top to bottom, left to right. A caption or a note just under a photo stays with it.</li>
  <li><b>By gaps, notes under photos</b>Split at the widest clear gap. A caption or a note just under a photo stays with it.</li>
  <li><b>By gaps, notes with the photo they sit by</b>New. As above, but a note stays with a photo it sits near on any side: under it, over it or beside it, and level with it.</li>
</ul>`
  : `<p class="lede">Each drawing is one frame seen from above. The numbers are the order the cards would be read in, and the line follows it. Where the four candidate rules disagree, the frame is drawn once for each result.</p>
<ul class="key">
  <li><b>Rows</b>Top to bottom, left to right among cards at about the same height. Every card on its own, captions included.</li>
  <li><b>Rows, notes tied to photos</b>Rows, but a caption stays with its photo, and so does a loose note sitting just under one.</li>
  <li><b>By gaps</b>Split at the widest clear gap, so what sits closer together is read together. Even spacing reads across; a clearly wider gutter makes columns. Captions stay with their photo.</li>
  <li><b>By gaps, notes tied to photos</b>By gaps, and a loose note just under a photo stays with it.</li>
</ul>`

const html = `<!doctype html><meta charset="utf-8"><title>Reading order examples</title>
<style>
  .wrap { font: 14px/1.45 var(--font-sans, system-ui, sans-serif); color: var(--foreground); }
  .lede { margin: 0 0 12px; color: var(--muted-foreground, var(--foreground)); max-width: 62ch; }
  .key { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 8px; margin: 0 0 20px; padding: 0; list-style: none; }
  .key li { background: var(--card); border: 1px solid var(--border); border-radius: var(--radius, 8px); padding: 10px 12px; }
  .key b { display: block; margin-bottom: 2px; }
  section { margin: 0 0 26px; }
  h2 { font-size: 15px; font-weight: 600; margin: 0 0 8px; display: flex; gap: 8px; align-items: baseline; text-wrap: balance; }
  h2 .n { font-variant-numeric: tabular-nums; color: var(--muted-foreground, var(--foreground)); min-width: 1.4em; }
  .same { margin: -4px 0 8px 1.9em; color: var(--muted-foreground, var(--foreground)); font-size: 13px; }
  .panels { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); }
  .panels.k1 { grid-template-columns: minmax(0, 340px); } .panels.k2 { grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); }
  figure { margin: 0; background: var(--card); border: 1px solid var(--border); border-radius: var(--radius, 8px); padding: 16px; }
  svg { display: block; width: 100%; height: auto; }
  figcaption { margin-top: 10px; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .chip { font-size: 12px; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--border); background: var(--secondary); color: var(--secondary-foreground, var(--foreground)); white-space: nowrap; }
  .chip.gaps, .chip.gaps-pair { border-color: var(--primary); }
  .order { flex-basis: 100%; font-size: 12px; color: var(--muted-foreground, var(--foreground)); font-variant-numeric: tabular-nums; }
  .frame { fill: none; stroke: var(--border); stroke-dasharray: 4 3; }
  .photo { stroke: var(--border); }
  .photo.t1 { fill: color-mix(in oklab, var(--chart-1) 34%, var(--card)); }
  .photo.t2 { fill: color-mix(in oklab, var(--chart-2) 34%, var(--card)); }
  .photo.t3 { fill: color-mix(in oklab, var(--chart-3) 34%, var(--card)); }
  .photo.t4 { fill: color-mix(in oklab, var(--chart-4) 34%, var(--card)); }
  .glyph { fill: color-mix(in oklab, var(--foreground) 16%, transparent); }
  .note { fill: var(--background); stroke: var(--border); }
  .caption { fill: none; stroke: none; }
  .line { fill: color-mix(in oklab, var(--foreground) 22%, transparent); }
  .path { fill: none; stroke: var(--primary); stroke-opacity: 0.55; stroke-linejoin: round; stroke-linecap: round; }
  .badge { fill: var(--primary); }
  .num { fill: var(--primary-foreground, #fff); font-weight: 700; text-anchor: middle; font-family: var(--font-sans, system-ui, sans-serif); }
</style>
<div class="wrap">
${INTRO}
${body}</div>`

const out = path.join(__dirname, ROUND === 2 ? 'reading-order-2.html' : 'reading-order.html')
fs.writeFileSync(out, html)
console.log(JSON.stringify(summary.map((s) => `${s.n}: ` + s.groups.map((g) => `[${g.rules.join(',')}] ${g.order.join(' ')}`).join('  ||  ')), null, 1))

if (ROUND === 2) {
  console.log('new rule on round one:')
  round1.forEach((ex, i) => console.log(' ' + (i + 1) + ': ' + R2[2].run(ex.cards).flatMap((b) => b.ids).join(' ')))
}
