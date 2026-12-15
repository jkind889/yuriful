// Round four: arrangements the owner's thirteen picks do not settle, each drawn in its two readings.
const fs = require('fs')
const path = require('path')

const src = fs.readFileSync(path.join(__dirname, 'make.cjs'), 'utf8')
const head = src.slice(0, src.indexOf('const ROUND ='))
const drawing = src.slice(src.indexOf('// ---- drawing'), src.indexOf('let body ='))
const style = src.slice(src.indexOf('<style>'), src.indexOf('</style>') + '</style>'.length)
const lib = new Function('require', '__dirname', head + drawing + '; return { P, N, blocksOf, rows, gaps, draw, esc }')(require, __dirname)
const { P, N, blocksOf, rows, gaps, draw, esc } = lib

/** The rule of round three. `mode` says which columns are read across: 'run' takes every unbroken run of
 *  photo-only and note-only columns that holds both; 'one' gives each photo column one note column, the
 *  one on its right when there is one. */
function across(cards, mode) {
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
    const kinds = parts.map(of)
    const groups = []
    if (mode === 'run') {
      let run = []
      const flush = () => { if (run.length) { const ks = new Set(run.map((i) => kinds[i])); if (run.length > 1 && ks.has('photos') && ks.has('notes')) groups.push(run); else run.forEach((i) => groups.push([i])); run = [] } }
      parts.forEach((_, i) => { if (kinds[i] === 'mixed') { flush(); groups.push([i]) } else run.push(i) })
      flush()
    } else {
      const used = new Set()
      parts.forEach((_, i) => {
        if (kinds[i] !== 'photos' || used.has(i)) return
        if (kinds[i + 1] === 'notes' && !used.has(i + 1)) { groups.push([i, i + 1]); used.add(i).add(i + 1) }
        else if (kinds[i - 1] === 'notes' && !used.has(i - 1)) { groups.push([i - 1, i]); used.add(i).add(i - 1) }
      })
      parts.forEach((_, i) => { if (!used.has(i)) groups.push([i]) })
      groups.sort((a, b) => a[0] - b[0])
    }
    return groups.flatMap((g) => (g.length > 1 ? rows(g.flatMap((i) => parts[i])) : go(parts[g[0]])))
  }
  return go(blocksOf(cards, { captions: true, pair: true }))
}
const ids = (blocks) => blocks.flatMap((b) => b.ids)
const plainRows = (cards) => ids(rows(blocksOf(cards, { captions: true, pair: true })))

const col = (make, name, x, w, n = 3) => Array.from({ length: n }, (_, i) => make(`${name}${i + 1}`, x, 20 + i * 110, w, 90))
const photos = (name, x, tint0) => Array.from({ length: 3 }, (_, i) => P(`${name}${i + 1}`, x, 20 + i * 110, 180, 90, ((tint0 + i) % 4) + 1))
const below = (gap) => ({
  w: 660, h: 20 + 150 + gap + 46 + 20,
  cards: [P('A', 20, 20, 200, 150, 1), P('B', 230, 20, 200, 150, 2), P('C', 440, 20, 200, 150, 3),
    N('note a', 20, 170 + gap, 200, 46), N('note b', 230, 170 + gap, 200, 46), N('note c', 440, 170 + gap, 200, 46)],
})
const TIED = ['A', 'note a', 'B', 'note b', 'C', 'note c']; const APART = ['A', 'B', 'C', 'note a', 'note b', 'note c']

const frames = []
{
  const ex = { title: 'A column of photos with a column of notes on each side', w: 760, h: 350, cards: [...col(N, 'L', 20, 180), ...photos('P', 290, 0), ...col(N, 'R', 560, 180)] }
  frames.push({ ex, left: ['Straight across: left note, photo, right note', ids(across(ex.cards, 'run'))], right: ['The left notes first, then each photo with the note on its right', ids(across(ex.cards, 'one'))] })
}
{
  const ex = { title: 'Two columns of photos and a column of notes', w: 760, h: 350, cards: [...photos('a', 20, 0), ...photos('b', 290, 1), ...col(N, 'n', 560, 180)] }
  frames.push({ ex, left: ['Straight across: photo, photo, note', ids(across(ex.cards, 'run'))], right: ['The first photos down, then each second photo with its note', ids(across(ex.cards, 'one'))] })
}
{
  const ex = { title: 'Two columns of photos with a wide gutter between them', w: 520, h: 350, cards: [...photos('L', 20, 0), ...photos('R', 320, 2)] }
  frames.push({ ex, left: ['Down the left, then down the right (as two columns of notes are)', ids(across(ex.cards, 'run'))], right: ['Across, a pair at a time', plainRows(ex.cards)] })
}
{
  const ex = { title: 'A column of photos beside a column that holds two notes and a photo', w: 560, h: 350,
    cards: [...photos('P', 20, 0), N('n1', 360, 20, 180, 90), N('n2', 360, 130, 180, 90), P('Q', 360, 240, 180, 90, 4)] }
  frames.push({ ex, left: ['Down the left, then down the right', ids(across(ex.cards, 'run'))], right: ['Across, a pair at a time', plainRows(ex.cards)] })
}
{
  const ex = { title: 'Photos packed tight, a note under each, half a photo’s height below', ...below(75) }
  frames.push({ ex, left: ['Each note with its photo', TIED], right: ['The photos, then the notes', APART] })
}
{
  const ex = { title: 'The same, with the notes a whole photo’s height below', ...below(150) }
  frames.push({ ex, left: ['Each note with its photo', TIED], right: ['The photos, then the notes', APART] })
}

const fig = (ex, [label, order]) => `<figure>${draw(ex, order)}<figcaption><span class="chip title">${esc(label)}</span><span class="order">${order.map(esc).join(' → ')}</span></figcaption></figure>`
let body = `<p class="lede"><b>Taken as settled from your answers:</b> things are read in the groups the gaps make, columns included; a caption or a note just under a photo stays with it; and a column of photos beside a column of notes is read across, each photo and then the notes level with it. Two columns of notes read down the left, then down the right, and the far side note is read last.</p>
<p class="lede">Your thirteen picks do not say how these six read. Each is drawn in its two readings. Left or right for each; nothing here is decided.</p>`
frames.forEach((f, i) => {
  body += `<section><h2><span class="n">${i + 1}</span>${esc(f.ex.title)}</h2><div class="panels k2">${fig(f.ex, f.left)}${fig(f.ex, f.right)}</div></section>`
  console.log(`${i + 1}. ${f.ex.title}\n   left:  ${f.left[1].join(' ')}\n   right: ${f.right[1].join(' ')}`)
})
body += `<p class="lede">For frames 5 and 6: on 6 December you kept each note with its photo when the notes sat about a quarter of a photo’s height below.</p>`

const html = `<!doctype html><meta charset="utf-8"><title>Reading order, round four</title>
${style.replace('</style>', `  .lede { max-width: 68ch; }
  .chip.title { white-space: normal; border-radius: 8px; }
</style>`)}
<div class="wrap">
${body}</div>`
fs.writeFileSync(path.join(__dirname, 'reading-order-4.html'), html)
