// Round five: the owner's nineteen picks against one rule (rows, with what sits under a photo or a
// row of photos kept with it), and the two questions that are left.
const fs = require('fs')
const path = require('path')

const src = fs.readFileSync(path.join(__dirname, 'make.cjs'), 'utf8')
const head = src.slice(0, src.indexOf('const ROUND ='))
const drawing = src.slice(src.indexOf('// ---- drawing'), src.indexOf('let body ='))
const style = src.slice(src.indexOf('<style>'), src.indexOf('</style>') + '</style>'.length)
const lib = new Function('require', '__dirname', head + drawing + '; return { P, N, round1, round2, rows, box, union, draw, esc }')(require, __dirname)
const { P, N, round1, round2, rows, box, union, draw, esc } = lib

// ---- the rule ----------------------------------------------------------------------------
// 1. A caption stays with its photo.
// 2. A note under a photo stays with it: no further below than the photo is tall,
//    with at least three quarters of its width under the photo, and not much wider than it.
// 3. A text under a row of photos stays with the row: under two or more photos that are level with
//    each other, no further below than they are tall.
// 4. The blocks are read in rows: the highest starts a row, those whose middle is level with it
//    join, left to right; then again with what is left.
function rule(cards) {
  const blocks = new Map(cards.filter((c) => c.kind !== 'caption').map((c) => [c.id, { ids: [c.id], box: box(c) }]))
  for (const c of cards) if (c.kind === 'caption') { const b = blocks.get(c.captionOf); b.ids.push(c.id); b.box = union(b.box, box(c)) }
  const photosOf = () => cards.filter((c) => c.kind === 'photo')
  const over = (n, p) => Math.min(n.x + n.w, p.x + p.w) - Math.max(n.x, p.x)
  for (const n of cards.filter((c) => c.kind === 'note')) {
    let best = null
    for (const p of photosOf()) {
      const gap = n.y - (p.y + p.h)
      if (gap < 0 || gap > p.h || over(n, p) < 0.75 * n.w || n.w > 1.25 * p.w) continue
      if (!best || gap < best.gap) best = { p, gap }
    }
    if (best && blocks.has(best.p.id) && blocks.get(best.p.id).ids.length === 1) {
      const b = blocks.get(best.p.id); b.ids.push(n.id); b.box = union(b.box, box(n)); blocks.delete(n.id)
    }
  }
  for (const n of cards.filter((c) => c.kind === 'note' && blocks.has(c.id))) {
    const above = photosOf().filter((p) => blocks.has(p.id) && n.y - (p.y + p.h) >= 0 && n.y - (p.y + p.h) <= p.h && over(n, p) >= 0.5 * p.w)
    if (above.length < 2) continue
    const level = above.every((p) => above.every((q) => Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y) > 0))
    if (!level) continue
    const members = rows(above.map((p) => blocks.get(p.id)))
    const merged = { ids: [...members.flatMap((b) => b.ids), n.id], box: members.map((b) => b.box).reduce(union, box(n)) }
    for (const p of above) blocks.delete(p.id)
    blocks.delete(n.id)
    blocks.set(merged.ids[0], merged)
  }
  return rows([...blocks.values()]).flatMap((b) => b.ids)
}
const plainRows = (cards) => rows(cards.map((c) => ({ ids: [c.id], box: box(c) }))).flatMap((b) => b.ids)

// ---- round four's frames (as in make4.cjs) -----------------------------------------------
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

// The owner's picks: 6 December (round one), 8 December (rounds two, three and four).
const picks = [
  [1, 1, 'A cap A B cap B C cap C'], [1, 2, 'A note a B note b C note c'], [1, 3, 'A note a B note b C note c'],
  [1, 5, 'L1 R1 L2 L3 R2'], [1, 6, 'L1 R1 L2 R2 L3 R3'], [1, 7, 'title P1 n1 n2 P2 n3'],
  [1, 10, 'heading P1 P2 P3 paragraph side note'],
  [2, 1, 'title P1 n1 n2 P2 n3'], [2, 2, 'title P1 n1 n2 P2 n3'], [2, 3, 'title P1 n1 n2 P2 n3'],
  [2, 4, 'P1 n1 P2 n2 P3 n3'], [2, 5, 'n1 P1 n2 P2'], [2, 7, 'P1 under 1 beside 1 P2 under 2 beside 2'],
  [4, 1, 'L1 P1 R1 L2 P2 R2 L3 P3 R3'], [4, 2, 'a1 a2 a3 b1 n1 b2 n2 b3 n3'], [4, 3, 'L1 R1 L2 R2 L3 R3'],
  [4, 4, 'P1 n1 P2 n2 P3 Q'], [4, 5, 'A note a B note b C note c'], [4, 6, 'A note a B note b C note c'],
]
const sets = { 1: round1, 2: round2, 4: round4 }
let hits = 0
for (const [r, n, want] of picks) {
  const got = rule(sets[r][n - 1].cards).join(' ')
  if (got === want) hits++; else console.log(`misses round ${r} frame ${n}: gives ${got}; picked ${want}`)
}
console.log(`the rule gives ${hits} of ${picks.length} picks`)
for (const [r, frames] of Object.entries(sets)) frames.forEach((ex, i) => { if (!picks.some((p) => p[0] === +r && p[1] === i + 1)) console.log(`not picked, round ${r} frame ${i + 1}: ${rule(ex.cards).join(' ')}`) })

// ---- the page ----------------------------------------------------------------------------
const fig = (ex, order, label, note) => `<figure>${draw(ex, order)}<figcaption><span class="chip title">${esc(label)}</span><span class="order">${order.map(esc).join(' → ')}</span>${note ? `<span class="order">${esc(note)}</span>` : ''}</figcaption></figure>`
const two = ex4 => round4[ex4 - 1]
const close = {
  title: 'The heading frame again, with the side note moved close to the photos', w: 800, h: 370,
  cards: [N('heading', 20, 20, 300, 40), P('P1', 20, 90, 180, 150, 1), P('P2', 220, 90, 180, 150, 2), P('P3', 420, 90, 180, 150, 3),
    N('paragraph', 20, 270, 580, 80), N('side note', 630, 140, 150, 80)],
}

let body = `<p class="lede"><b>What your nineteen answers add up to.</b> Not gaps and columns after all: you read in rows, left to right, also across a wide gutter. Two things stay together and are read as one: a photo and what sits under it (its caption, or a note up to the photo’s own height below), and a row of photos and the text under that row. That rule gives eighteen of the nineteen.</p>`
body += `<section><h2><span class="n">1</span>The one answer that does not fit</h2>
<p class="same">Two columns of photos and a column of notes: you chose the right-hand reading, the first photos down and then each second photo with its note. In the three frames around it you chose straight across. Which do you mean here?</p>
<div class="panels k2">${fig(two(2), rule(two(2).cards), 'Straight across, as the rule reads it')}${fig(two(2), 'a1 a2 a3 b1 n1 b2 n2 b3 n3'.split(' '), 'What you chose: the first photos down, then pairs')}</div>
<div class="panels k2" style="margin-top:12px">${fig(two(3), rule(two(3).cards), 'For comparison: two columns of photos, as you chose')}${fig(two(1), rule(two(1).cards), 'For comparison: notes on each side, as you chose')}</div></section>`
body += `<section><h2><span class="n">2</span>Why the side note is read last</h2>
<p class="same">You read the far side note after the paragraph. I take that to mean the paragraph belongs to the row of photos above it, so whatever is beside them waits. If so, it holds when the side note sits close too. Left or right?</p>
<div class="panels k2">${fig(close, rule(close.cards), 'The paragraph stays with its photos; the side note after')}${fig(close, plainRows(close.cards), 'A close side note is read with the photos, before the paragraph')}</div></section>`

const html = `<!doctype html><meta charset="utf-8"><title>Reading order, round five</title>
${style.replace('</style>', `  .lede { max-width: 68ch; }
  .same { max-width: 68ch; margin-left: 1.9em; }
  .chip.title { white-space: normal; border-radius: 8px; }
</style>`)}
<div class="wrap">
${body}</div>`
fs.writeFileSync(path.join(__dirname, 'reading-order-5.html'), html)
