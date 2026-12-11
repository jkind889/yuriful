// Draws the choices made on 11 December 2026 for a card's side handles in a Masonry or Grid frame
// (plan rules H3 and H4 of Slice 8) and for a picture with a caption beside it in a grid (E4), each
// beside the option not taken. Every position is worked out by a small version of the rule, so the
// drawings are true.
// Usage: node make.cjs <out dir>   (writes layout-span-questions.html there)
//
// Decided by the coordinator under the owner's go-ahead for the night; left for the owner to overturn.
const fs = require('fs')
const path = require('path')
const outDir = process.argv[2]

const COL = ['#c98b5e', '#7f9cb5', '#b5a26a', '#8fae8b', '#b57f93', '#8d86b8', '#a3907c']
const LET = 'ABCDEFG'
const ACCENT = '#3b6fd4'
const r = (n) => Math.round(n * 10) / 10
const VB = 228

const PAD = 6
const GAP = 4
const FY = 18
const FW = 150
const FX = (VB - FW) / 2
const COLS = 3
const colW = (FW - 2 * PAD - GAP * (COLS - 1)) / COLS
const colLeft = (c) => FX + PAD + c * (colW + GAP)

function im(x, y, w, h, i, opacity = 1) {
  const fs_ = Math.min(10, Math.max(5, Math.min(w, h) * 0.45))
  return (
    `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="2.5" fill="${COL[i % COL.length]}" opacity="${opacity}"/>` +
    `<text x="${r(x + w / 2)}" y="${r(y + h / 2 + fs_ * 0.36)}" text-anchor="middle" font-size="${r(fs_)}" font-weight="600" fill="#fff">${LET[i]}</text>`
  )
}
function fr(x, y, w, h, tag) {
  return (
    `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="5" fill="var(--card)" stroke="var(--border)" stroke-width="1.2"/>` +
    `<text x="${r(x + w - 1)}" y="${r(y - 5)}" font-size="8.5" text-anchor="end" fill="var(--muted-foreground)">${tag}</text>`
  )
}
// The selected card's outline with its two side handles; `pulled` is the handle held, `to` where the pointer is.
function selected(x, y, w, h, pulled, to) {
  const mid = y + h / 2
  const knob = (kx, held) =>
    `<rect x="${r(kx - 2.4)}" y="${r(mid - 2.4)}" width="4.8" height="4.8" rx="1" fill="${held ? ACCENT : '#fff'}" stroke="${ACCENT}" stroke-width="0.9"/>`
  let s = `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="2.5" fill="none" stroke="${ACCENT}" stroke-width="1.1"/>`
  s += knob(x, pulled === 'left') + knob(x + w, pulled === 'right')
  if (to !== undefined) s += pointer(to, mid)
  return s
}
function pointer(x, y) {
  return `<path d="M${r(x)} ${r(y)} l0 9 l2.4 -2.2 l1.7 3.9 l1.5 -0.7 l-1.7 -3.8 l3.2 -0.2 z" fill="#1c1c1c" stroke="#fff" stroke-width="0.6"/>`
}
function pull(fromX, toX, y) {
  const dir = toX > fromX ? 1 : -1
  return (
    `<line x1="${r(fromX)}" y1="${r(y)}" x2="${r(toX - dir * 3)}" y2="${r(y)}" stroke="${ACCENT}" stroke-width="0.9" stroke-dasharray="2 1.6"/>` +
    `<path d="M${r(toX)} ${r(y)} l${-dir * 3.4} -2 l0 4 z" fill="${ACCENT}"/>`
  )
}

// Masonry with every column showing (plan rule M4): each card under what its column holds; a
// two-column card under both its columns.
function masonry(items) {
  const hs = Array(COLS).fill(0)
  return items.map((it) => {
    const span = it.span ?? 1
    let top = 0
    for (let k = it.col; k < it.col + span; k++) top = Math.max(top, hs[k])
    const w = colW * span + GAP * (span - 1)
    const h = it.h ?? w / it.a
    for (let k = it.col; k < it.col + span; k++) hs[k] = top + h + GAP
    return { ...it, x: colLeft(it.col), y: FY + PAD + top, w, h }
  })
}

// The same board in every masonry drawing: six photos, D the one whose handle is pulled.
// `d` says where D is and how wide.
function board(d) {
  return masonry([
    { k: 0, a: 1.3, col: 0 },
    { k: 1, a: 1.5, col: 1 },
    { k: 2, a: 1.2, col: 2 },
    { k: 3, a: 1.6, ...d },
    { k: 4, a: 1.1, col: 0 },
    { k: 5, a: 1.4, col: 2 },
    { k: 6, a: 1.25, col: 1 },
  ])
}
// Tall enough for the tallest of the boards drawn.
const FRAME_H = Math.max(...[{ col: 0, span: 2 }, { col: 1, span: 2 }, { col: 1 }, { col: 2 }].map((d) => Math.max(...board(d).map((p) => p.y + p.h)))) + PAD - FY
function drawBoard(d, handle, opt = {}) {
  const placed = board(d)
  const D = placed.find((p) => p.k === 3)
  let s = fr(FX, FY, FW, FRAME_H, '3 columns')
  for (const p of placed) if (p.k !== 3) s += im(p.x, p.y, p.w, p.h, p.k)
  if (opt.stretch) {
    // Not taken: D drawn at the width pulled, out of shape, over its neighbour; nothing else has moved.
    const x0 = handle === 'left' ? opt.to : D.x
    const w = handle === 'left' ? D.x + D.w - opt.to : opt.to - D.x
    s += im(x0, D.y, w, D.h, 3, 0.9) + selected(x0, D.y, w, D.h, handle, undefined)
    s += pointer(opt.to, D.y + D.h / 2)
    return { s, h: FY + FRAME_H + 12 }
  }
  s += im(D.x, D.y, D.w, D.h, 3) + selected(D.x, D.y, D.w, D.h, handle, undefined)
  if (opt.from !== undefined) s += pull(opt.from, opt.to, D.y + D.h / 2 - 5)
  if (opt.to !== undefined) s += pointer(opt.to, D.y + D.h / 2)
  return { s, h: FY + FRAME_H + 12 }
}

// 1. Pulled by its left handle, from the middle column.
const midLeftEdge = colLeft(1)
const leftTo = colLeft(0) + colW * 0.25
const growLeft = drawBoard({ col: 0, span: 2 }, 'left', { from: midLeftEdge, to: leftTo })
const growRightAnyway = drawBoard({ col: 1, span: 2 }, 'left', { from: midLeftEdge, to: leftTo })

// 2. Pulled by its right handle, in the last column: there is no column on that side.
const lastRightEdge = colLeft(2) + colW
const outTo = lastRightEdge + 26
const otherSide = drawBoard({ col: 1, span: 2 }, 'right', { from: lastRightEdge, to: outTo })
const nothing = drawBoard({ col: 2 }, 'right', { from: lastRightEdge, to: outTo })

// 3. What you see while you pull the right handle of a card in the middle column.
const midRightEdge = colLeft(1) + colW
const partTo = midRightEdge + colW * 0.8
const snapped = drawBoard({ col: 1, span: 2 }, 'right', { from: midRightEdge, to: partTo })
const stretched = drawBoard({ col: 1 }, 'right', { stretch: true, to: partTo })

// 4. A picture with a caption beside it in a grid (E4): a tall picture, so the square stops it.
const CELL = colW
const CAP_GAP = 2.5
function gridCaption(mode) {
  // Y46: picture and caption narrowed by the same share until picture + gap + caption is the slot.
  const natural = { pic: 80, cap: 20 } // as they were before the frame fitted them
  const aspect = 0.5 // the picture is twice as tall as it is wide
  const room = CELL - CAP_GAP
  const share = room / (natural.pic + natural.cap)
  let pic = natural.pic * share
  let cap = natural.cap * share
  if (pic / aspect > CELL) {
    pic = CELL * aspect
    if (mode === 'rest') cap = room - pic
  }
  const pairW = pic + CAP_GAP + cap
  const x = colLeft(0) + (CELL - pairW) / 2
  const y = FY + PAD
  const picH = pic / aspect
  let s = fr(FX, FY, FW, 2 * CELL + GAP + 2 * PAD, '3 columns')
  for (let c = 0; c < 3; c++)
    for (let row = 0; row < 2; row++)
      s += `<rect x="${r(colLeft(c))}" y="${r(y + row * (CELL + GAP))}" width="${r(CELL)}" height="${r(CELL)}" rx="2.5" fill="none" stroke="var(--border)" stroke-width="0.7" stroke-dasharray="2 2"/>`
  s += im(x, y + (CELL - picH) / 2, pic, picH, 0)
  const size = 4.6
  const fitChars = Math.max(1, Math.floor((cap - 2) / (size * 0.52)))
  const words = []
  let line = ''
  for (let word of ['Peel', 'session', '1979']) {
    while (word.length > fitChars) {
      if (line) words.push(line)
      line = ''
      words.push(word.slice(0, fitChars))
      word = word.slice(fitChars)
    }
    if (line && (line + ' ' + word).length > fitChars) {
      words.push(line)
      line = word
    } else line = line ? line + ' ' + word : word
  }
  if (line) words.push(line)
  const capX = x + pic + CAP_GAP
  const capTop = y + (CELL - words.length * size * 1.25) / 2
  s += `<rect x="${r(capX)}" y="${r(y + 2)}" width="${r(cap)}" height="${r(CELL - 4)}" rx="1.2" fill="none" stroke="var(--border)" stroke-width="0.5"/>`
  s += words.map((w, k) => `<text x="${r(capX + 1.2)}" y="${r(capTop + size * (0.85 + k * 1.25))}" font-size="${size}" fill="var(--muted-foreground)">${w}</text>`).join('')
  const others = [
    [1, 0, 1, 1.4],
    [2, 0, 2, 0.8],
    [0, 1, 3, 1],
    [1, 1, 4, 1.2],
  ]
  for (const [c, row, k, a] of others) {
    const w = Math.min(CELL, CELL * a)
    const h = w / a
    s += im(colLeft(c) + (CELL - w) / 2, y + row * (CELL + GAP) + (CELL - h) / 2, w, h, k)
  }
  return { s, h: FY + 2 * CELL + GAP + 2 * PAD + 12 }
}
const capRest = gridCaption('rest')
const capShare = gridCaption('share')

function question(title, lede, figs, caps) {
  const H = Math.ceil(Math.max(...figs.map((f) => f.h)))
  const cells = figs
    .map(
      (f, k) =>
        `<figure><svg viewBox="0 0 ${VB} ${H}" role="img" aria-label="${caps[k][0]}">${f.s}</svg>` +
        `<figcaption><b>${caps[k][0]}</b>${caps[k][1]}${caps[k][2] ? ` <span class="adds">To switch: ${caps[k][2]}</span>` : ''}</figcaption></figure>`,
    )
    .join('')
  return `<section class="q"><h3>${title}</h3><p class="lede">${lede}</p><div class="row">${cells}</div></section>`
}

const CSS = `<!doctype html><html><head><meta charset="utf-8"><style>
.q{margin:0 0 26px}
.q h3{font:600 15px var(--font-sans);margin:0 0 4px}
.q p.lede{margin:0 0 10px;color:var(--muted-foreground);font-size:13px;line-height:1.45}
p.intro{margin:0 0 18px;font-size:13px;line-height:1.45}
.row{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;align-items:start}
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
  '<p class="intro">Four choices I made overnight for cards two columns wide, each beside the option I did not take. You settled that pulling a card’s side handle makes it two columns wide and the rest flow round it. In the first three, D is the selected card in a Masonry frame and the blue square is the handle being pulled. In each pair the left drawing is what is being built.</p>' +
  question(
    '1. Which way a card grows',
    'D stood in the middle column. Its left handle is pulled to the left.',
    [growLeft, growRightAnyway],
    [
      ['Chosen: toward the handle you pull', 'D takes its own column and the one to its left. Pulled by its right handle it takes the one to its right. Brought back to one column, it keeps the column on the side you did not pull.', ''],
      [
        'Not taken: always to the right',
        'A two-column card always takes its own column and the one to its right, whichever handle is pulled. Pulled to the left, D grows away from the pointer.',
        'one rule fewer in the editor and its tests; part of the same step.',
      ],
    ],
  ) +
  question(
    '2. No column on the side you pull',
    'D stood in the last column. Its right handle is pulled to the right, past the frame’s edge.',
    [otherSide, nothing],
    [
      ['Chosen: it takes the column on the other side', 'D is two columns wide and takes the middle column with its own, the way a two-column card in the last column is already placed.', ''],
      [
        'Not taken: nothing happens',
        'A card can only grow toward the handle pulled, so D stays one column wide. To widen it you pull its left handle.',
        'one more guard in the editor and its tests; part of the same step.',
      ],
    ],
  ) +
  question(
    '3. What you see while you pull',
    'D stood in the middle column. Its right handle has been pulled most of the way across the next column.',
    [snapped, stretched],
    [
      ['Chosen: the frame as letting go would leave it', 'Past one and a half columns D is drawn two columns wide and the other cards have already gone round it. Below that it is drawn one column wide. It is never in between.', ''],
      [
        'Not taken: the card follows the pointer',
        'D is drawn at the width pulled, out of shape and over its neighbour, and everything takes its place when you let go.',
        'a second way of drawing a held card; an implementer round and a review.',
      ],
    ],
  ) +
  question(
    '4. In a grid, a tall picture with a caption beside it',
    'A picture with a caption beside it shares its place with the caption (settled). In a grid a tall picture is also stopped by the square, which leaves room over.',
    [capRest, capShare],
    [
      ['Chosen: the caption takes the room the picture leaves', 'The picture is as tall as the square and the caption is as wide as what is left, so the pair fills its cell’s width.', ''],
      [
        'Not taken: both keep their share',
        'The caption keeps the narrower width the sharing gave it, and the pair sits in the middle of its cell with room on both sides. Measured from the pair as drawn, it also comes out a little different each time the frame is arranged, so it would need a rule of its own.',
        'a stored share for the pair, so the answer stays the same; an implementer round and a review.',
      ],
    ],
  )

fs.writeFileSync(path.join(outDir, 'layout-span-questions.html'), page + '</body></html>')
