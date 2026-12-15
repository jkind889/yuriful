// The order things are read in, as the plan of Slice 4 states it (R1 to R7), run against every frame
// that was drawn for the owner and the reading they picked for each.
//
//   node rule.cjs          checks the picks and lists what the rule gives for the frames not picked
//   node rule.cjs frames   prints every frame as JSON: its cards with their boxes, and the reading
//
// This is a record for the plan and a source of literal examples for tests. The app's own code is
// `src/model/reading/order.ts`; nothing in the app reads this file.
const fs = require('fs')
const path = require('path')

const src = fs.readFileSync(path.join(__dirname, 'make.cjs'), 'utf8')
const lib = new Function('require', '__dirname', src.slice(0, src.indexOf('// ---- the candidate rules')) + '; return { P, N, round1, round2 }')(require, __dirname)
const { P, N, round1, round2 } = lib

const col = (make, name, x, w, n = 3) => Array.from({ length: n }, (_, i) => make(`${name}${i + 1}`, x, 20 + i * 110, w, 90))
const photos = (name, x, tint0) => Array.from({ length: 3 }, (_, i) => P(`${name}${i + 1}`, x, 20 + i * 110, 180, 90, ((tint0 + i) % 4) + 1))
const below = (gap) => ({
  w: 660, h: 20 + 150 + gap + 46 + 20,
  cards: [P('A', 20, 20, 200, 150, 1), P('B', 230, 20, 200, 150, 2), P('C', 440, 20, 200, 150, 3),
    N('note a', 20, 170 + gap, 200, 46), N('note b', 230, 170 + gap, 200, 46), N('note c', 440, 170 + gap, 200, 46)],
})
const round4 = [
  { title: 'A column of photos with a column of notes on each side', w: 760, h: 350, cards: [...col(N, 'L', 20, 180), ...photos('P', 290, 0), ...col(N, 'R', 560, 180)] },
  { title: 'Two columns of photos and a column of notes', w: 760, h: 350, cards: [...photos('a', 20, 0), ...photos('b', 290, 1), ...col(N, 'n', 560, 180)] },
  { title: 'Two columns of photos with a wide gutter between them', w: 520, h: 350, cards: [...photos('L', 20, 0), ...photos('R', 320, 2)] },
  { title: 'A column of photos beside a column that holds two notes and a photo', w: 560, h: 350, cards: [...photos('P', 20, 0), N('n1', 360, 20, 180, 90), N('n2', 360, 130, 180, 90), P('Q', 360, 240, 180, 90, 4)] },
  { title: 'Photos packed tight, a note under each, half a photo’s height below', ...below(75) },
  { title: 'The same, with the notes a whole photo’s height below', ...below(150) },
]
const round5 = [
  { title: 'A heading, a row of photos, a paragraph under them, and a side note close to the photos', w: 800, h: 370,
    cards: [N('heading', 20, 20, 300, 40), P('P1', 20, 90, 180, 150, 1), P('P2', 220, 90, 180, 150, 2), P('P3', 420, 90, 180, 150, 3),
      N('paragraph', 20, 270, 580, 80), N('side note', 630, 140, 150, 80)] },
]
const sets = { 1: round1, 2: round2, 4: round4, 5: round5 }

// ---- the rule (R1 to R6 of the plan) -----------------------------------------------------
const boxOf = (c) => ({ left: c.x, top: c.y, right: c.x + c.w, bottom: c.y + c.h })
const union = (a, b) => ({ left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) })

/** R4: the highest block starts a row; blocks whose middle is level with it join; left to right. `stored` breaks ties (R6). */
function rows(blocks) {
  let rest = blocks.slice(); const out = []
  while (rest.length) {
    rest.sort((a, b) => a.box.top - b.box.top || a.box.left - b.box.left || a.stored - b.stored)
    const seed = rest[0]
    const inRow = rest.filter((b) => { const mid = (b.box.top + b.box.bottom) / 2; return b === seed || (mid >= seed.box.top && mid <= seed.box.bottom) })
    inRow.sort((a, b) => a.box.left - b.box.left || a.box.top - b.box.top || a.stored - b.stored)
    out.push(...inRow); rest = rest.filter((b) => !inRow.includes(b))
  }
  return out
}

function order(cards) {
  const stored = new Map(cards.map((c, i) => [c.id, i]))
  const images = cards.filter((c) => c.kind === 'photo')
  const texts = cards.filter((c) => c.kind === 'note')
  const overX = (a, b) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const gapUnder = (t, i) => t.y - (i.y + i.h)
  const first = (list, key) => list.slice().sort((a, b) => key(a) - key(b) || a.x - b.x || stored.get(a.id) - stored.get(b.id))[0]

  // R1: every image is a block with its caption; every other text is a block of its own.
  const blocks = new Map()
  for (const c of cards) if (c.kind !== 'caption') blocks.set(c.id, { ids: [c.id], box: boxOf(c), stored: stored.get(c.id) })
  for (const c of cards) if (c.kind === 'caption') { const b = blocks.get(c.captionOf); b.ids.push(c.id); b.box = union(b.box, boxOf(c)) }

  // R2: a note under a photo. Each text names the nearest image it sits under; each image takes the nearest text that names it.
  const names = new Map()
  for (const t of texts) {
    const under = images.filter((i) => gapUnder(t, i) >= 0 && gapUnder(t, i) <= i.h && overX(t, i) >= 0.75 * t.w && t.w <= 1.25 * i.w)
    if (under.length) names.set(t.id, first(under, (i) => gapUnder(t, i)))
  }
  const taken = new Set()
  for (const i of images) {
    const mine = texts.filter((t) => names.get(t.id) === i)
    if (!mine.length) continue
    const t = first(mine, (x) => gapUnder(x, i))
    const b = blocks.get(i.id); b.ids.push(t.id); b.box = union(b.box, boxOf(t)); blocks.delete(t.id); taken.add(t.id)
  }

  // R3: a text under a row of photos. Texts are taken from the top; an image belongs to one row at most.
  const inRow = new Set()
  const free = texts.filter((t) => !taken.has(t.id)).sort((a, b) => a.y - b.y || a.x - b.x || stored.get(a.id) - stored.get(b.id))
  for (const t of free) {
    const above = images.filter((i) => !inRow.has(i.id) && gapUnder(t, i) >= 0 && gapUnder(t, i) <= i.h && overX(t, i) >= 0.5 * i.w)
    if (above.length < 2) continue
    const nearest = first(above, (i) => gapUnder(t, i))
    const row = above.filter((i) => Math.min(i.y + i.h, nearest.y + nearest.h) - Math.max(i.y, nearest.y) > 0)
    if (row.length < 2) continue
    const members = rows(row.map((i) => blocks.get(i.id)))
    const merged = { ids: [...members.flatMap((b) => b.ids), t.id], box: members.map((b) => b.box).reduce(union, boxOf(t)), stored: Math.min(...members.map((b) => b.stored)) }
    for (const i of row) { blocks.delete(i.id); inRow.add(i.id) }
    blocks.delete(t.id)
    blocks.set(merged.ids[0], merged)
  }

  // R4: rows.
  return rows([...blocks.values()]).flatMap((b) => b.ids)
}

// ---- the owner's picks -------------------------------------------------------------------
// Round one on 6 December 2026; the rest on 8 December 2026. Frames 5 and 6 of round one are as
// corrected on 8 December ("my December 8 picks stand"); frame 2 of round four is as corrected the
// same day ("straight across").
const picks = [
  [1, 1, 'A cap A B cap B C cap C'], [1, 2, 'A note a B note b C note c'], [1, 3, 'A note a B note b C note c'],
  [1, 5, 'L1 R1 L2 L3 R2'], [1, 6, 'L1 R1 L2 R2 L3 R3'], [1, 7, 'title P1 n1 n2 P2 n3'],
  [1, 10, 'heading P1 P2 P3 paragraph side note'],
  [2, 1, 'title P1 n1 n2 P2 n3'], [2, 2, 'title P1 n1 n2 P2 n3'], [2, 3, 'title P1 n1 n2 P2 n3'],
  [2, 4, 'P1 n1 P2 n2 P3 n3'], [2, 5, 'n1 P1 n2 P2'], [2, 7, 'P1 under 1 beside 1 P2 under 2 beside 2'],
  [4, 1, 'L1 P1 R1 L2 P2 R2 L3 P3 R3'], [4, 2, 'a1 b1 n1 a2 b2 n2 a3 b3 n3'], [4, 3, 'L1 R1 L2 R2 L3 R3'],
  [4, 4, 'P1 n1 P2 n2 P3 Q'], [4, 5, 'A note a B note b C note c'], [4, 6, 'A note a B note b C note c'],
  [5, 1, 'heading P1 P2 P3 paragraph side note'],
]
const pickOf = (r, n) => picks.find((p) => p[0] === r && p[1] === n)

if (process.argv[2] === 'frames') {
  const out = []
  for (const [r, frames] of Object.entries(sets)) {
    frames.forEach((ex, i) => {
      const pick = pickOf(+r, i + 1)
      out.push({
        set: +r, frame: i + 1, title: ex.title,
        cards: ex.cards.map((c) => ({ id: c.id, kind: c.kind === 'photo' ? 'image' : c.kind === 'note' ? 'text' : 'caption', ...(c.captionOf ? { captionOf: c.captionOf } : {}), left: c.x, top: c.y, width: c.w, height: c.h })),
        read: order(ex.cards),
        pickedByOwner: Boolean(pick),
      })
    })
  }
  console.log(JSON.stringify(out, null, 1))
} else {
  let hits = 0
  for (const [r, n, want] of picks) {
    const got = order(sets[r][n - 1].cards).join(' ')
    if (got === want) hits++; else console.log(`misses set ${r} frame ${n}: gives ${got}; picked ${want}`)
  }
  console.log(`the rule gives ${hits} of ${picks.length} picks`)
  for (const [r, frames] of Object.entries(sets)) frames.forEach((ex, i) => { if (!pickOf(+r, i + 1)) console.log(`not picked, set ${r} frame ${i + 1} (${ex.title}): ${order(ex.cards).join(' ')}`) })
}
