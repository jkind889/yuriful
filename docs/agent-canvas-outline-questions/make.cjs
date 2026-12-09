// Draws questions for Slice 9 (how an agent's outline becomes a board: spec rules 51 and 55, section 16
// item 8) and Slice 10 (a pin cropped out of view, section 16 item 9; where a request card sits, rule 73).
// Usage: node make.cjs <out dir>   (writes outline-questions-1.html, outline-questions-2.html and pin-questions.html there)
//
// Put to the owner on 8 December 2026. Their picks: 1 B, 2 A, 3 A, 4 D, 5 B (kept at the nearest edge), 6 B.
// Recorded in the spec as O1 to O4 (section 9.2) and R1, R2 (section 11.1).
const fs = require('fs')
const path = require('path')
const outDir = process.argv[2]

const COL = ['#c98b5e', '#7f9cb5', '#b5a26a', '#8fae8b', '#b57f93', '#8d86b8', '#c9a15e', '#6fa3a0']
const r = (n) => Math.round(n * 10) / 10
const VB = 228
const PAD = 7
const GAP = 5

const ln = (x1, y, x2, sw, stroke) => `<line x1="${r(x1)}" y1="${r(y)}" x2="${r(x2)}" y2="${r(y)}" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round"/>`
// A text card built from parts: {k:'h'} a heading, {k:'p',n} a paragraph of n lines, {k:'li',n} a list item.
function card(x, y, w, parts, o = {}) {
  let yy = y + 5
  let s = ''
  for (const p of parts) {
    if (p.k === 'h') { s += ln(x + 6, yy + 3, x + 6 + (w - 12) * 0.55, 3.2, 'var(--foreground)'); yy += 9.5 }
    else
      for (let i = 0; i < p.n; i++) {
        if (p.k === 'li' && i === 0) s += `<circle cx="${r(x + 7.5)}" cy="${r(yy + 3)}" r="1.4" fill="var(--muted-foreground)"/>`
        const x1 = x + (p.k === 'li' ? 12.5 : 6)
        const x2 = x + w - 6 - (i === p.n - 1 ? (w - 12) * (p.short ?? 0.35) : 0)
        s += ln(x1, yy + 3, x2, 1.6, 'var(--muted-foreground)')
        yy += 6.5
      }
    yy += 1.5
  }
  const h = yy - y + 2.5
  const stroke = o.request ? 'var(--primary)' : 'var(--muted-foreground)'
  return { s: `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="2.5" fill="var(--background)" stroke="${stroke}" stroke-width="${o.request ? 1.6 : 1}"/>` + s, h }
}
function pic(x, y, w, h, i) {
  return `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="2.5" fill="${COL[i % COL.length]}"/>`
}
function frameBox(x, y, w, h, name, tag) {
  return (
    `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="5" fill="var(--card)" stroke="var(--border)" stroke-width="1.2"/>` +
    `<text x="${r(x + 1)}" y="${r(y - 5)}" font-size="8.5" fill="var(--muted-foreground)">${name}</text>` +
    (tag ? `<text x="${r(x + w - 1)}" y="${r(y - 5)}" font-size="8.5" text-anchor="end" fill="var(--muted-foreground)">${tag}</text>` : '')
  )
}
// A column frame: each item at the frame's width, one under another.
function colFrame(x, y, w, name, items) {
  let yy = y + PAD
  let s = ''
  for (const it of items) {
    if (it.a) { const h = (w - 2 * PAD) / it.a; s += pic(x + PAD, yy, w - 2 * PAD, h, it.i); yy += h + GAP }
    else { const c = card(x + PAD, yy, w - 2 * PAD, it.parts); s += c.s; yy += c.h + GAP }
  }
  const h = yy - GAP + PAD - y
  return { s: frameBox(x, y, w, h, name, 'column') + s, h }
}
function masonryFrame(x, y, w, name, cols, items) {
  const colW = (w - 2 * PAD - GAP * (cols - 1)) / cols
  const hs = Array(cols).fill(0)
  let s = ''
  for (const it of items) {
    const c = hs.indexOf(Math.min(...hs))
    const px = x + PAD + c * (colW + GAP)
    const py = y + PAD + hs[c]
    if (it.a) { const h = colW / it.a; s += pic(px, py, colW, h, it.i); hs[c] += h + GAP }
    else { const cd = card(px, py, colW, it.parts); s += cd.s; hs[c] += cd.h + GAP }
  }
  const h = Math.max(...hs) - GAP + 2 * PAD
  return { s: frameBox(x, y, w, h, name, 'masonry') + s, h }
}
const P = (n, short) => ({ k: 'p', n, short })
const H = { k: 'h' }
const LI = (n = 1) => ({ k: 'li', n })
const FY = 20

function q1() {
  const x = 39, w = 150
  const mk = (items) => { const f = colFrame(x, FY, w, 'Sleeve direction', items.map((parts) => ({ parts }))); return { s: f.s, h: FY + f.h + 10 } }
  return [
    mk([[P(2)], [H], [P(1, 0.2)], [P(1, 0.4)], [H], [P(1, 0.3)]]),
    mk([[P(2)], [H, P(1, 0.2), P(1, 0.4)], [H, P(1, 0.3)]]),
    mk([[P(2)], [H], [P(1, 0.2), P(1, 0.4)], [H], [P(1, 0.3)]]),
  ]
}
function q2() {
  const x = 39, w = 150
  const a = colFrame(x, FY, w, 'Formats', [{ parts: [LI(), LI(), LI()] }])
  const b = colFrame(x, FY, w, 'Formats', [{ parts: [P(1, 0.3)] }, { parts: [P(1, 0.15)] }, { parts: [P(1, 0.35)] }])
  const c1 = colFrame(8, FY, 102, 'Formats', [{ parts: [LI(), LI(), LI()] }])
  const c2 = colFrame(118, FY, 102, 'References', [{ a: 1.6, i: 0 }, { parts: [P(1, 0.3)] }, { a: 1.6, i: 1 }, { parts: [P(1, 0.4)] }])
  return [
    { s: a.s, h: FY + a.h + 10 },
    { s: b.s, h: FY + b.h + 10 },
    { s: c1.s + c2.s, h: FY + Math.max(c1.h, c2.h) + 10 },
  ]
}
function q3() {
  const w = 34, hs = [30, 44, 24, 34, 26], g = 7
  const mini = (x, y, h, k) => {
    let s = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="var(--card)" stroke="var(--border)" stroke-width="1.2"/>`
    for (let yy = y + 5; yy + 5 <= y + h - 3; yy += 8) s += `<rect x="${x + 4}" y="${yy}" width="${w - 8}" height="5" rx="1.2" fill="var(--muted-foreground)" opacity="0.45"/>`
    return s + `<text x="${x + w / 2}" y="${y - 3}" text-anchor="middle" font-size="8" fill="var(--muted-foreground)">${k + 1}</text>`
  }
  const top = 18
  const row = hs.map((h, k) => mini(17 + k * (w + g), top, h, k)).join('')
  const second = top + Math.max(...hs.slice(0, 3)) + 16
  const wrap = hs.map((h, k) => mini(57 + (k % 3) * (w + g), k < 3 ? top : second, h, k)).join('')
  let y = top
  const stack = hs.map((h, k) => { const s = mini(97, y, h, k); y += h + 14; return s }).join('')
  const H_ = y
  return [{ s: row, h: H_ }, { s: wrap, h: H_ }, { s: stack, h: H_ }]
}
function q4() {
  const items = [{ a: 1.5, i: 0 }, { a: 0.8, i: 1 }, { a: 1.3, i: 2 }, { parts: [P(2)] }, { a: 1.0, i: 3 }, { a: 1.4, i: 4 }]
  const a = colFrame(79, FY, 70, 'Tour', items)
  const b = masonryFrame(24, FY, 180, 'Tour', 3, items)
  return [{ s: a.s, h: FY + a.h + 10 }, { s: b.s, h: FY + a.h + 10 }]
}

// ---------- pins
let clipN = 0
function photo(x, y, w, h, show) {
  const id = `c${++clipN}`
  const art =
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#c9a15e"/>` +
    `<circle cx="${x + w * 0.3}" cy="${y + h * 0.32}" r="${h * 0.16}" fill="#f2dfae"/>` +
    `<path d="M${x} ${y + h * 0.75} L${x + w * 0.35} ${y + h * 0.5} L${x + w * 0.6} ${y + h * 0.7} L${x + w * 0.82} ${y + h * 0.45} L${x + w} ${y + h * 0.62} L${x + w} ${y + h} L${x} ${y + h} z" fill="#8a6b4a"/>`
  if (!show) return `<g>${art}</g>`
  return (
    `<clipPath id="${id}"><rect x="${x}" y="${y}" width="${show}" height="${h}" rx="2.5"/></clipPath><g clip-path="url(#${id})">${art}</g>` +
    `<rect x="${x + show}" y="${y}" width="${w - show}" height="${h}" fill="none" stroke="var(--muted-foreground)" stroke-width="1" stroke-dasharray="2 3"/>`
  )
}
const dot = (x, y, o = 1) => `<g opacity="${o}"><circle cx="${x}" cy="${y}" r="7" fill="var(--primary)" stroke="var(--background)" stroke-width="1.5"/><text x="${x}" y="${y + 3}" text-anchor="middle" font-size="8.5" font-weight="700" fill="var(--background)">1</text></g>`
function q5() {
  const x = 24, y = 30, w = 150, h = 100
  const reg = { x: x + 108, y: y + 28, w: 34, h: 30 }
  const region = `<rect x="${reg.x}" y="${reg.y}" width="${reg.w}" height="${reg.h}" fill="none" stroke="#fff" stroke-width="1.5" stroke-dasharray="3 2"/>`
  const bubble = (bx, by) => { const c = card(bx, by, 62, [P(2, 0.5)], { request: true }); return c.s }
  const keep = 84
  const chip = `<rect x="${x + keep - 70}" y="${y + h - 16}" width="66" height="12" rx="6" fill="var(--background)" stroke="var(--primary)" stroke-width="1"/><text x="${x + keep - 37}" y="${y + h - 7.5}" text-anchor="middle" font-size="7" fill="var(--primary)">1 pin outside crop</text>`
  const H_ = y + h + 30
  return [
    { s: photo(x, y, w, h) + region + dot(reg.x, reg.y) + bubble(reg.x - 20, reg.y + reg.h + 6), h: H_ },
    { s: photo(x, y, w, h, keep) + chip, h: H_ },
    { s: photo(x, y, w, h, keep) + dot(x + keep, reg.y, 0.6) + bubble(x + keep - 20, reg.y + 14), h: H_ },
  ]
}
function q6() {
  const fx = 12, fy = 44, fw = 128, fh = 96
  const inside = pic(fx + 8, fy + 8, 52, 40, 0) + pic(fx + 66, fy + 8, 44, 52, 1) + pic(fx + 8, fy + 54, 40, 34, 2) + pic(fx + 54, fy + 66, 50, 22, 3)
  const base = frameBox(fx, fy, fw, fh, 'Sleeves') + inside
  const req = (x, y) => { const c = card(x, y, 66, [P(3, 0.4)], { request: true }); return { ...c, s: c.s + `<circle cx="${x + 66}" cy="${y}" r="6" fill="var(--primary)"/><text x="${x + 66}" y="${y + 3}" text-anchor="middle" font-size="8.5" font-weight="700" fill="var(--background)">?</text>` } }
  const H_ = fy + fh + 44
  const a = req(fx + fw + 8, fy)
  const b = req(150, 158)
  const tether = `<path d="M${fx + fw} ${fy + fh - 20} C ${fx + fw + 30} ${fy + fh - 20}, ${150 + 20} ${158 - 30}, ${150 + 30} ${158}" fill="none" stroke="var(--primary)" stroke-width="1.4"/>`
  const badge = `<circle cx="${fx + fw}" cy="${fy}" r="7.5" fill="var(--primary)" stroke="var(--background)" stroke-width="1.5"/><text x="${fx + fw}" y="${fy + 3.2}" text-anchor="middle" font-size="9.5" font-weight="700" fill="var(--background)">?</text>`
  return [{ s: base + a.s, h: H_ }, { s: base + tether + b.s, h: H_ }, { s: base + badge, h: H_ }]
}

function question(n, title, lede, figs, caps, extra = '') {
  const Hh = Math.ceil(Math.max(...figs.map((f) => f.h)))
  let letter = 0
  const cells = figs
    .map((f, k) => {
      const plain = caps[k][3]
      const head = plain ? caps[k][0] : `${'ABCD'[letter++]}. ${caps[k][0]}`
      return (
        `<figure><svg viewBox="0 0 ${VB} ${Hh}" role="img" aria-label="${caps[k][0]}">${f.s}</svg>` +
        `<figcaption><b>${head}</b>${caps[k][1]}${caps[k][2] ? ` <span class="adds">Adds: ${caps[k][2]}</span>` : ''}</figcaption></figure>`
      )
    })
    .join('')
  return `<section class="q"><h3>${n}. ${title}</h3>${lede}<div class="row">${cells}</div>${extra}</section>`
}
const lede = (t) => `<p class="lede">${t}</p>`
const pre = (t) => `<pre>${t}</pre>`

const HEAD = `<!doctype html><html><head><meta charset="utf-8"><style>
.q{margin:0 0 30px}
.q h3{font:600 15px var(--font-sans);margin:0 0 4px}
.q p.lede,p.intro{margin:0 0 10px;color:var(--muted-foreground);font-size:13px;line-height:1.45}
p.intro{margin-bottom:22px;color:var(--foreground)}
p.extra{margin:10px 0 0;font-size:12.5px;line-height:1.45}
pre{margin:0 0 10px;padding:10px 12px;background:var(--code-background);border-radius:var(--radius);font:12px/1.5 var(--font-mono);white-space:pre-wrap}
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
  '<p class="intro">An agent makes a board by writing an outline; Yuriful turns it into frames and cards (Slice 9). A “##” heading is a frame. These are about the rest.</p>' +
  question(
    1,
    'A smaller heading inside a frame',
    pre('## Sleeve direction\nWarm grain, matte stock, thin cobalt border.\n\n### Why matte\nGloss fights the grain.\n\nIt shows fingerprints.\n\n### Open questions\nGatefold or single?'),
    q1(),
    [
      ['Every block is a card', 'Each heading and each paragraph is its own card: six here.', 'the simplest rule; many small cards to move one by one.'],
      ['A heading and what is under it make one card', 'Three cards: the opening line, “Why matte” with its two paragraphs, “Open questions” with its line.', 'grouping by heading; a long section becomes one tall card.'],
      ['The heading is a card, and what is under it is one card', 'Five cards: headings stand alone as labels, the paragraphs of a section stay together.', 'the same grouping, with the heading split off.'],
    ],
  ) +
  question(
    2,
    'A list',
    pre('## Formats\n- Gatefold, 180 g\n- Single sleeve, printed inner\n- Obi strip, numbered') + lede('For C, a second frame whose list items each hold a picture: “- ![](sun.jpg) Warm, low sun”.'),
    q2(),
    [
      ['The whole list is one card', 'One card with three bullet lines, however long each item is.', 'nothing; a list of references with pictures cannot be made this way.'],
      ['Every item is a card', 'Three cards, each holding one item’s words.', 'nothing; a plain shopping-style list is scattered into cards.'],
      ['By what the items hold', 'Items of words only stay one card. Items that hold a picture, or more than one paragraph, become a card each. This rule guesses.', 'the guess and its grid; the agent cannot force the other outcome unless a marker is added for it.'],
    ],
  )

const page1b =
  HEAD +
  question(
    3,
    'How the frames are laid out on the new board',
    lede('An outline with five “##” headings of different lengths. The numbers are the order they were written in.'),
    q3(),
    [
      ['One row, tops in line', 'Left to right, like columns on a wall.', 'nothing beyond the row; a long outline makes a very wide board.'],
      ['Rows of three', 'Left to right, then a new row under the tallest frame above.', 'a wrap count, and the gap rule under uneven frames.'],
      ['One under another', 'Down the page, like a document.', 'nothing beyond the stack; a very tall board.'],
    ],
  ) +
  question(
    4,
    'Which layout each frame gets',
    lede('A frame of five pictures and one note. Rule 55 says an agent-made frame always uses a layout.'),
    q4(),
    [
      ['Always column', 'Every frame stacks its contents at the frame’s width.', 'nothing; picture-heavy frames become very tall.'],
      ['By what is in it', 'A frame that is mostly pictures gets masonry; otherwise column. This rule guesses.', 'the guess (what counts as mostly pictures) and its examples.'],
    ],
    '<p class="extra"><b>C. The agent says.</b> The outline may name a layout under a heading (“layout: masonry”); column when it says nothing. <span class="adds">Adds: one line of outline grammar; the result depends on the agent remembering to say.</span></p>' +
      '<p class="extra"><b>D. B and C together.</b> The agent may say; when it does not, the frame is chosen by what is in it. <span class="adds">Adds: both.</span></p>',
  )

const page2 =
  HEAD +
  '<p class="intro">Slice 10: pointing at part of a picture, and leaving a request on the canvas.</p>' +
  question(
    5,
    'A pin whose part of the picture is cropped away',
    lede('A pin marks a region near the right edge. You then crop the picture to its left part. The pin is stored on the original picture, so widening the crop always brings it back.'),
    q5(),
    [
      ['Before the crop', 'The pin, its region and its note.', '', true],
      ['Hidden, with a count', 'The pin is not drawn. The picture shows that one pin lies outside the crop; clicking that offers to widen the crop.', 'the count and its action.'],
      ['Kept at the nearest edge', 'The pin sits dimmed on the crop’s edge, level with its region, and its note still opens.', 'the edge position rule; a pin that points at nothing you can see.'],
    ],
    '<p class="extra">In both, an agent reading the picture is still given the pin, marked as outside the crop.</p>',
  ) +
  question(
    6,
    'Where a request sits',
    lede('You leave “Find three more like these” on the frame “Sleeves”.'),
    q6(),
    [
      ['Docked to what it is about', 'It sits outside the frame’s top right corner and moves with the frame.', 'a docking rule for a frame, a selection and a picture region, and what happens when two requests share a target.'],
      ['A card of its own, joined by a line', 'You put it anywhere; a line runs to what it is about and stretches when either moves.', 'a line from a card to a frame, a selection or a region, which wires do not do today.'],
      ['A mark on the target', 'Only a badge shows; the words and the answers open when you click it.', 'a pop-up for the words and answers; requests are easy to miss on a busy board.'],
    ],
  )

fs.writeFileSync(path.join(outDir, 'outline-questions-1.html'), page1 + TAIL)
fs.writeFileSync(path.join(outDir, 'outline-questions-2.html'), page1b + TAIL)
fs.writeFileSync(path.join(outDir, 'pin-questions.html'), page2 + TAIL)
console.log('written')
