// Draws the choices for two of the three areas of layout frames that reviews flagged twice in a row
// (Step 8b, commits 06f0dcbd and e4852d8a): a new text started inside a layout frame, and a picture
// whose caption is snapped to a place along its edge. The third area, a note changed in its file, is
// not a question of where things sit and is put in words in the plan.
// Every position is worked out by a small version of each candidate, so the drawings are true.
// Usage: node make.cjs <out dir>   (writes layout-8b-questions.html there)
//
// Put to the owner on 11 December 2026. Not answered yet.
const fs = require('fs')
const path = require('path')
const outDir = process.argv[2]

const COL = ['#c98b5e', '#7f9cb5', '#b5a26a', '#8fae8b', '#b57f93', '#8d86b8']
const LET = 'ABCDEF'
const ACCENT = '#3b6fd4'
const r = (n) => Math.round(n * 10) / 10
const VB = 190
const PAD = 6
const GAP = 4
const FY = 18

function im(x, y, w, h, i) {
  const fs_ = Math.min(10, Math.max(5, Math.min(w, h) * 0.45))
  return (
    `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="2.5" fill="${COL[i % COL.length]}"/>` +
    `<text x="${r(x + w / 2)}" y="${r(y + h / 2 + fs_ * 0.36)}" text-anchor="middle" font-size="${r(fs_)}" font-weight="600" fill="#fff">${LET[i]}</text>`
  )
}
function fr(x, y, w, h, tag) {
  return (
    `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="5" fill="var(--card)" stroke="var(--border)" stroke-width="1.2"/>` +
    `<text x="${r(x + w - 1)}" y="${r(y - 5)}" font-size="8.5" text-anchor="end" fill="var(--muted-foreground)">${tag}</text>`
  )
}
// The text being typed into: paper with the editing outline and a caret, no words yet.
function draft(x, y, w, h) {
  return (
    `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="1.5" fill="#f4ecd8" stroke="${ACCENT}" stroke-width="1"/>` +
    `<line x1="${r(x + 4)}" y1="${r(y + 3)}" x2="${r(x + 4)}" y2="${r(y + h - 3)}" stroke="#3b352b" stroke-width="0.9"/>`
  )
}
function click(x, y) {
  return `<path d="M${r(x)} ${r(y)} l0 9 l2.4 -2.2 l1.7 3.9 l1.5 -0.7 l-1.7 -3.8 l3.2 -0.2 z" fill="#1c1c1c" stroke="#fff" stroke-width="0.6"/>`
}

// ---- 1. A new text started between two cards of a Column frame ------------------------------
const CW = 92
const CX = (VB - CW) / 2
const inner = CW - 2 * PAD
const PHOTOS = [1.9, 1.6, 2.1] // A, B, C: width over height
const DRAFT_H = 13
// Where the Text tool was pressed: in the gap between A and B.
function column(mode) {
  let y = FY + PAD
  let s = ''
  let pressY = 0
  const parts = []
  PHOTOS.forEach((a, k) => {
    const h = inner / a
    if (k === 1) {
      pressY = y - GAP / 2
      if (mode === 'room') {
        parts.push(draft(CX + PAD, y, inner, DRAFT_H))
        y += DRAFT_H + GAP
      }
    }
    parts.push(im(CX + PAD, y, inner, h, k))
    y += h + GAP
  })
  if (mode === 'end') {
    parts.push(draft(CX + PAD, y, inner, DRAFT_H))
    y += DRAFT_H + GAP
  }
  const frameH = y - GAP + PAD - FY
  s += fr(CX, FY, CW, frameH, 'Column')
  s += parts.join('')
  // Floating: the new text lies where it was pressed, over the cards, and nothing has moved.
  if (mode === 'float') s += draft(CX + PAD + 10, pressY - 2, inner * 0.72, DRAFT_H)
  s += click(CX + PAD + 12, pressY + (mode === 'float' ? 4 : 0))
  return { s, h: FY + Math.max(frameH, 118) + 12 }
}

// ---- 2. A caption snapped to a place along its picture's edge, in Masonry -------------------
const MW = 150
const MX = (VB - MW) / 2
const COLS = 3
const colW = (MW - 2 * PAD - GAP * (COLS - 1)) / COLS
const colLeft = (c) => MX + PAD + c * (colW + GAP)
const CAP_H = 8
const CAP_GAP = 2
const CAP_W = 40 // the caption's own width
const SNAP = 0.85 // where along the bottom edge its middle was snapped: near the right end
function cap(x, y, w) {
  return (
    `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${CAP_H}" rx="1.2" fill="#f4ecd8" stroke="#bfae84" stroke-width="0.7"/>` +
    `<text x="${r(x + w / 2)}" y="${r(y + 5.9)}" text-anchor="middle" font-size="4.8" fill="#3b352b">Peel, 1979</text>`
  )
}
function masonry(mode) {
  const y0 = FY + PAD
  const aspect = 1.25
  let s = ''
  // B, the captioned picture, in the middle column.
  let picW = colW
  let picX = colLeft(1)
  let capX
  let capW = CAP_W
  if (mode === 'centre') {
    capW = colW
    capX = picX
  } else if (mode === 'asbuilt') {
    capX = picX + picW * SNAP - CAP_W / 2
  } else {
    // The box around the pair is the column's width: the picture is as much smaller as that takes,
    // and the caption keeps its width and its place along the edge.
    // pair width = max(picW, picW * SNAP + CAP_W / 2) = colW
    picW = (colW - CAP_W / 2) / SNAP
    capX = picX + picW * SNAP - CAP_W / 2
  }
  const picH = picW / aspect
  const pairH = picH + CAP_GAP + CAP_H
  const others = [
    [0, 0, 1.3],
    [2, 2, 1.1],
  ]
  let bottom = y0 + pairH
  for (const [c, k, a] of others) {
    const h = colW / a
    s += im(colLeft(c), y0, colW, h, k)
    const h2 = colW / 1.6
    s += im(colLeft(c), y0 + h + GAP, colW, h2, k + 3)
    bottom = Math.max(bottom, y0 + h + GAP + h2)
  }
  s += im(colLeft(1), y0 + pairH + GAP, colW, colW / 1.5, 4)
  bottom = Math.max(bottom, y0 + pairH + GAP + colW / 1.5)
  const frameH = bottom + PAD - FY
  s = fr(MX, FY, MW, frameH, '3 columns') + s + im(picX, y0, picW, picH, 1) + cap(capX, y0 + picH + CAP_GAP, capW)
  return { s, h: FY + frameH + 12 }
}

function question(title, lede, figs, caps) {
  const H = Math.ceil(Math.max(...figs.map((f) => f.h)))
  const cells = figs
    .map(
      (f, k) =>
        `<figure><svg viewBox="0 0 ${VB} ${H}" role="img" aria-label="${caps[k][0]}">${f.s}</svg>` +
        `<figcaption><b>${caps[k][0]}</b>${caps[k][1]} <span class="adds">Adds: ${caps[k][2]}</span></figcaption></figure>`,
    )
    .join('')
  return `<section class="q"><h3>${title}</h3><p class="lede">${lede}</p><div class="row">${cells}</div></section>`
}

const CSS = `<!doctype html><html><head><meta charset="utf-8"><style>
.q{margin:0 0 26px}
.q h3{font:600 15px var(--font-sans);margin:0 0 4px}
.q p.lede{margin:0 0 10px;color:var(--muted-foreground);font-size:13px;line-height:1.45}
p.intro{margin:0 0 18px;font-size:13px;line-height:1.45}
.row{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;align-items:start}
figure{margin:0}
svg{width:100%;height:auto;display:block;background:var(--secondary);border-radius:var(--radius)}
svg text{font-family:var(--font-sans)}
figcaption{font-size:12.5px;line-height:1.42;margin-top:6px}
figcaption b{display:block}
.adds{display:block;color:var(--muted-foreground)}
@media (max-width:560px){.row{grid-template-columns:1fr}}
</style></head><body>`

const page =
  CSS +
  '<p class="intro">Two parts of layout frames were found wrong by two reviews in a row, so I have stopped fixing them and they are yours to choose: make the rule simpler, take the behaviour out, or fix it a third time. Each drawing is one choice.</p>' +
  question(
    '1. A text you start inside a layout frame',
    'You press with the Text tool between A and B. First it landed at the bottom of the frame. After the fix it lands where you pressed, but the empty text already counts as a card: leaving it empty can change the stacking order and leave an undo step, and typing then takes two.',
    [column('float'), column('end'), column('room')],
    [
      [
        'Simpler: it joins when you finish',
        'The new text lies where you pressed, over the cards, and nothing moves while you type. When you click away it takes the place between A and B, as one undo step. Esc on an empty one leaves nothing, because nothing had changed.',
        'an implementer round that removes the handling of an empty text in a frame, and its reviews.',
      ],
      [
        'Cut: it goes to the end',
        'A text started anywhere in the frame goes after the last card, and you drag it to where you want it. Pictures and pasted things still land where you put them.',
        'a small implementer round and its reviews; “lands where you press” no longer holds for a new text.',
      ],
      [
        'Fix again: room opens as you press',
        'As built: B and C move down at once and the empty text stands between A and B. The third fix would keep the empty text out of the stacking order and out of what is saved until it has words.',
        'an implementer round in the same code as the last two fixes, and its reviews.',
      ],
    ],
  ) +
  question(
    '2. A caption snapped to a place along its picture’s edge',
    'B has a caption you snapped near the right end of its bottom edge. First a caption beside a picture covered the next column; that is fixed. A caption with a snapped place still sticks out of its picture’s place: here over C’s column.',
    [masonry('centre'), masonry('asbuilt'), masonry('box')],
    [
      [
        'Simpler: in a layout frame a caption sits square to its picture',
        'Under or over the picture it is the picture’s width; beside it, it starts level with the picture’s top. Where you snapped it is kept and used again when the picture leaves the frame or layout is turned off.',
        'an implementer round that removes the snapped place from the arranging, and its reviews.',
      ],
      [
        'Cut: leave it',
        'As built: the caption stays where you snapped it and can lie over the next card. It would be recorded as a known limit, and you centre the caption yourself when it matters.',
        'nothing.',
      ],
      [
        'Fix again: the pair is fitted as one box',
        'The picture is made as much smaller as it takes for picture and caption together, wherever the caption sits, to fit the place. B is smaller than its neighbours.',
        'an implementer round working out that box for every side, snapped place and tilt, and its reviews.',
      ],
    ],
  )

fs.writeFileSync(path.join(outDir, 'layout-8b-questions.html'), page + '</body></html>')
