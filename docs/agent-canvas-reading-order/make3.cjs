// Round three: the owner's thirteen picks against the candidates, and one more candidate drawn.
// Reuses the cards, rules and drawing of make.cjs without changing it.
const fs = require('fs')
const path = require('path')

const src = fs.readFileSync(path.join(__dirname, 'make.cjs'), 'utf8')
const head = src.slice(0, src.indexOf('const ROUND ='))
const drawing = src.slice(src.indexOf('// ---- drawing'), src.indexOf('let body ='))
const style = src.slice(src.indexOf('<style>'), src.indexOf('</style>') + '</style>'.length)
const lib = new Function('require', '__dirname', head + drawing + '; return { round1, round2, blocksOf, rows, gaps, RULES, R2, draw, esc }')(require, __dirname)
const { round1, round2, blocksOf, rows, gaps, RULES, R2, draw, esc } = lib

// ---- the new candidate -------------------------------------------------------------------
// By gaps, with notes under photos tied; and where a column of photos stands beside a column of
// notes, the two are read across: each photo, then the notes level with it.
function across(cards) {
  const kind = (id) => cards.find((c) => c.id === id).kind
  const isPhoto = (b) => kind(b.ids[0]) === 'photo'
  const isNote = (b) => b.ids.length === 1 && kind(b.ids[0]) === 'note'
  const of = (part) => (part.every(isPhoto) ? 'photos' : part.every(isNote) ? 'notes' : 'mixed')
  const go = (blocks) => {
    if (blocks.length <= 1) return blocks
    const acrossGaps = gaps(blocks, 'top', 'bottom'); const down = gaps(blocks, 'left', 'right')
    const widest = (g) => Math.max(0, ...g.map((x) => x.size))
    const A = widest(acrossGaps); const D = widest(down)
    if (!A && !D) return rows(blocks)
    const columns = D >= 1.5 * A
    const cuts = (columns ? down : acrossGaps).filter((g) => g.size >= 0.5 * (columns ? D : A)).map((g) => g.at).sort((a, b) => a - b)
    const key = columns ? 'left' : 'top'
    const parts = Array.from({ length: cuts.length + 1 }, () => [])
    for (const b of blocks) parts[cuts.filter((c) => c < b.box[key]).length].push(b)
    if (!columns) return parts.flatMap(go)
    const out = []; let run = []
    const flush = () => {
      const kinds = new Set(run.map(of))
      if (run.length > 1 && kinds.has('photos') && kinds.has('notes')) out.push(...rows(run.flat()))
      else for (const p of run) out.push(...go(p))
      run = []
    }
    for (const p of parts) { if (of(p) === 'mixed') { flush(); out.push(...go(p)) } else run.push(p) }
    flush()
    return out
  }
  return go(blocksOf(cards, { captions: true, pair: true }))
}

const ids = (blocks) => blocks.flatMap((b) => b.ids)
const run = (rule, ex) => ids(rule.run(ex.cards)).join(' ')
const NEW = { key: 'across', name: 'By gaps, photos and notes side by side read across', run: across }
const ROWS = R2[0]

// The owner's picks. Round one on 6 December 2026, round two ("left for all") on 8 December 2026.
const picks = [
  { round: 1, n: 1, order: 'A cap A B cap B C cap C' },
  { round: 1, n: 2, order: 'A note a B note b C note c' },
  { round: 1, n: 3, order: 'A note a B note b C note c' },
  { round: 1, n: 5, order: 'L1 L2 L3 R1 R2' },
  { round: 1, n: 6, order: 'L1 L2 L3 R1 R2 R3' },
  { round: 1, n: 7, order: 'title P1 n1 n2 P2 n3' },
  { round: 1, n: 10, order: 'heading P1 P2 P3 paragraph side note' },
  { round: 2, n: 1, order: 'title P1 n1 n2 P2 n3' },
  { round: 2, n: 2, order: 'title P1 n1 n2 P2 n3' },
  { round: 2, n: 3, order: 'title P1 n1 n2 P2 n3' },
  { round: 2, n: 4, order: 'P1 n1 P2 n2 P3 n3' },
  { round: 2, n: 5, order: 'n1 P1 n2 P2' },
  { round: 2, n: 7, order: 'P1 under 1 beside 1 P2 under 2 beside 2' },
]
const exOf = (p) => (p.round === 1 ? round1 : round2)[p.n - 1]

console.log('picks against each rule (ok or the order it gives):')
for (const rule of [...RULES, R2[2], NEW]) {
  const misses = picks.filter((p) => run(rule, exOf(p)) !== p.order)
  console.log(` ${rule.name}: ${picks.length - misses.length} of ${picks.length}` + misses.map((p) => `\n    misses round ${p.round} frame ${p.n}: ${run(rule, exOf(p))}`).join(''))
}
console.log('the new rule on the frames not picked:')
round1.forEach((ex, i) => { if (!picks.some((p) => p.round === 1 && p.n === i + 1)) console.log(`  round 1 frame ${i + 1}: ${run(NEW, ex)}  (rows: ${run(ROWS, ex)})`) })
round2.forEach((ex, i) => { if (!picks.some((p) => p.round === 2 && p.n === i + 1)) console.log(`  round 2 frame ${i + 1}: ${run(NEW, ex)}  (rows: ${run(ROWS, ex)})`) })

// ---- the page ----------------------------------------------------------------------------
const fig = (ex, order, chips, note) =>
  `<figure>${draw(ex, order)}<figcaption>${chips.map((c) => `<span class="chip ${c.cls || ''}">${esc(c.text)}</span>`).join('')}<span class="order">${order.map(esc).join(' → ')}</span>${note ? `<span class="order">${esc(note)}</span>` : ''}</figcaption></figure>`

let body = ''
const conflicts = picks.filter((p) => run(ROWS, exOf(p)) !== p.order)
body += `<h1>1. Where “left for all” and your picks of 6 December part</h1>
<p class="lede">Left, in all six of yesterday's frames, is one rule: <b>Rows, notes under photos</b>. It agrees with four of your seven earlier picks. In these three frames it reads differently from what you chose then.</p>`
for (const p of conflicts) {
  const ex = exOf(p)
  body += `<section><h2>${esc(ex.title)}</h2><div class="panels k2">`
  body += fig(ex, p.order.split(' ').reduce((acc, w) => acc, ids(R2[1].run(ex.cards))), [{ text: 'You picked this on 6 December', cls: 'gaps' }])
  body += fig(ex, ids(ROWS.run(ex.cards)), [{ text: 'What “left for all” gives' }])
  body += '</div></section>'
}

body += `<h1>2. One rule that gives all thirteen of your picks</h1>
<p class="lede">Read together, your answers say: things are read in the groups the gaps make, columns included, <b>except</b> that a column of photos standing beside a column of notes is read across, each photo and then the notes level with it. A caption or a note just under a photo stays with it. Here it is on the frames from section 1 and on yesterday's six. Nothing is decided: say where it reads wrongly.</p>`
const show = [
  ...conflicts.map((p) => ({ ex: exOf(p), was: 'as you picked on 6 December' })),
  ...picks.filter((p) => p.round === 2).map((p) => ({ ex: exOf(p), was: 'as you picked (left)' })),
]
body += '<div class="panels k2">'
for (const s of show) {
  const order = ids(across(s.ex.cards))
  body += fig(s.ex, order, [{ text: s.ex.title, cls: 'title' }], 'Reads ' + s.was + '.')
}
body += '</div>'

const html = `<!doctype html><meta charset="utf-8"><title>Reading order, round three</title>
${style.replace('</style>', `  h1 { font-size: 16px; font-weight: 650; margin: 18px 0 6px; }
  .lede { max-width: 68ch; }
  .chip.title { white-space: normal; border-radius: 8px; }
</style>`)}
<div class="wrap">
${body}</div>`
fs.writeFileSync(path.join(__dirname, 'reading-order-3.html'), html)
