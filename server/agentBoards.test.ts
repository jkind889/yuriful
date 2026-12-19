import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { afterEach, expect, it } from 'vitest'
import { isOtherBoardFile } from '../src/persistence/testing/otherBoards.ts'
import { Scene } from '../src/model/proposals/scene.ts'
import { readBoardFile, writeBoardFile } from '../src/model/boardFile.ts'
import { createAgentBoard, readAgentBoard } from './agentBoards.ts'
import { proposeChanges } from './agentProposals.ts'
import { connectTab, makePng, startProposalServer } from './proposals.testkit.ts'
import type { ProposalServer } from './proposals.testkit.ts'
import { run } from './readingCommand.ts'
import { createTempDir, removeDirQuietly, runInProcess } from './readingCommand.testkit.ts'
import { callTool } from './readingTools.ts'
import { vaultFonts } from './vaultFonts.ts'
import { historyKey, Vault } from './vault.ts'

const running: ProposalServer[] = []
afterEach(async () => {
  for (const s of running.splice(0)) await s.close()
})

const who = { agent: 'Sleeve study', run: 'research_1' }
const given = { title: 'Print', request: 'Compare these finishes', outline: '## Matte\nSoft light\n\n## Gloss\nSharp light' }

it('creates through the CLI and adds a card through MCP with two separate run identities', async () => {
  const server = await startProposalServer()
  running.push(server)
  const { dir, vault } = server
  const file = path.join(dir, 'study.json')
  fs.writeFileSync(file, JSON.stringify({ title: 'Missing outline' }))
  expect(await runInProcess(run, [dir, 'create-board', '--file', file])).toMatchObject({ code: 1, out: '' })
  expect(await callTool(dir, 'create_board', { ...given, outline: 'No frame' }, who)).toMatchObject({ isError: true })
  expect((await vault.list()).boards.filter(r => !isOtherBoardFile(r.file))).toHaveLength(1)
  fs.writeFileSync(file, JSON.stringify(given))
  const created = await runInProcess(run, [dir, 'create-board', '--file', file])
  expect(created).toMatchObject({ code: 0, err: '' })
  const row = (await vault.list()).boards.find(r => r.title === given.title)!
  expect(row.origin?.agent).toBe('Command line')
  const changes = [{ kind: 'add-text', words: 'Texture', place: { in: 'Matte' } }]
  const result = await callTool(dir, 'follow_up', { board: row.file, reason: 'Add detail', changes }, who)
  expect(result.text).toContain('applied')
  expect((await vault.history(row.file)).at(-1)?.author).toEqual({ kind: 'agent', name: who.agent, run: who.run })
  fs.writeFileSync(file, JSON.stringify(changes))
  const proposed = await runInProcess(run, [dir, 'follow-up', server.boardFile, '--reason', 'Add detail', '--file', file])
  expect(proposed.code).toBe(1) // No Matte frame on the personal board.
  fs.writeFileSync(file, JSON.stringify([{ kind: 'add-text', words: 'Texture' }]))
  const pending = await runInProcess(run, [dir, 'follow-up', server.boardFile, '--reason', 'Add detail', '--file', file])
  expect(pending.out).toContain('waits')
  expect(await vault.load(server.boardFile)).toMatchObject({ rev: server.boardRev })
})

it('switches to a proposal if a tab connects while the direct save is staged', async () => {
  const dir = createTempDir()
  let opening = false
  let open = false
  const vault = await Vault.open(dir, { device: 'test', onStep(step) { if (opening && step === 'temp') open = true } })
  try {
    const { doc } = readAgentBoard(dir, { ...given, run: who.run, images: {} })
    const created = await vault.createAgentBoard(doc, who.agent, given.request, who.run)
    if (!created.ok) throw Error(created.error)
    const row = (await vault.list()).boards.find(r => r.file === created.file)!
    opening = true
    const result = await vault.followUp(row.file, row.id!, { reason: 'One more', changes: [{ kind: 'add-text', words: 'Extra' }] }, who.agent, () => open)
    expect(result).toMatchObject({ ok: true })
    expect(await vault.load(row.file)).toMatchObject({ rev: created.rev })
    expect((await vault.list()).boards.find(r => r.file === created.file)?.pending).toBe(1)
  } finally {
    vault.close()
    removeDirQuietly(dir)
  }
})

it('keeps the saved masonry column after measuring text and uses dark paper for white ink', async () => {
  const draft = {
    outline: '## M\nlayout: masonry\n### Long\n' + 'many words '.repeat(12) + '\n\n### Short\n\n### Last',
    style: { frames: [{ name: 'M', columns: 2, cards: [{}, {}, { color: '#ffffff' }] }] },
  }
  const { doc } = readAgentBoard('.', { ...given, ...draft, run: who.run, images: {} })
  expect(doc.objects[2]?.column).toBe(0)
  const proof = await callTool('.', 'preview_board', draft)
  expect(proof.isError, proof.text).toBe(false)
  const image = await loadImage(Buffer.from(proof.image!.data, 'base64'))
  const ctx = createCanvas(image.width, image.height).getContext('2d')
  ctx.drawImage(image, 0, 0)
  const pixels = ctx.getImageData(0, 0, image.width, image.height).data
  const paper = [0, 0]
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i] === 43 && pixels[i + 1] === 47 && pixels[i + 2] === 56) {
      const side = (i / 4) % image.width < image.width / 2 ? 0 : 1
      paper[side]!++
    }
  }
  expect(paper[0]).toBeGreaterThan(1000)
  expect(paper[1]).toBe(0)
})

it('refuses styling against an older vault before uploading any pictures', async () => {
  const server = await startProposalServer()
  running.push(server)
  const mark = path.join(server.dir, '.yuriful', 'local', 'naky', 'running.json')
  const older = JSON.parse(fs.readFileSync(mark, 'utf8'))
  delete older.customStyles
  fs.writeFileSync(mark, JSON.stringify(older))
  const styled = await callTool(server.dir, 'create_board', { ...given, style: { frames: [{ name: 'Set', fill: 'transparent' }] }, outline: '## Set\n![Still](missing.png)' })
  expect(styled.text).toContain('Restart Yuriful')
  delete older.boardDesign
  fs.writeFileSync(mark, JSON.stringify(older))
  const result = await callTool(server.dir, 'create_board', { ...given, style: { gap: 72 }, outline: '## Set\n![Still](missing.png)' })
  expect(result.isError).toBe(true)
  expect(result.text).toContain('Restart Yuriful')
  expect((await createAgentBoard(server.dir, given, who)).ok).toBe(true)
})

async function fixture() {
  const server = await startProposalServer()
  running.push(server)
  const { dir, vault } = server
  const result = await createAgentBoard(dir, given, who)
  expect(result).toMatchObject({ ok: true })
  const row = (await vault.list()).boards.find(r => r.title === given.title)!
  const read = async () => {
    const loaded = await vault.load(row.file)
    if (loaded.state !== 'ok') throw Error(loaded.state)
    const parsed = readBoardFile(loaded.text)
    if (!parsed.ok) throw Error(parsed.detail)
    return { ...parsed, rev: loaded.rev }
  }
  const follow = (changes: unknown[]) => proposeChanges(dir, { board: row.file, reason: 'Edit the draft', changes }, who, true)
  return { server, dir, vault, row, read, follow }
}

it('keeps the original board, gives collisions separate files and ids, and drops attribution on a personal copy', async () => {
  const { server, dir, vault, row, read } = await fixture()
  const { meta, board } = await read()
  expect(row.origin).toEqual({ ...who, at: expect.any(Number), request: given.request })
  expect(meta.origin).toEqual(row.origin)
  expect(board.frames.map(f => f.name)).toEqual(['Matte', 'Gloss'])
  expect(board.frames[1]!.left).toBeGreaterThan(board.frames[0]!.left + board.frames[0]!.width)
  expect(board.frames[0]!.top).toBe(board.frames[1]!.top)
  expect((await vault.history(row.file))[0]?.author).toEqual({ kind: 'agent', name: who.agent, run: who.run })
  const image = path.join(dir, 'cover.png')
  fs.writeFileSync(image, makePng(40, 30))
  const result = await createAgentBoard(dir, { ...given, outline: `## Cover\nlinks to: Notes\n![Sun](<${image.replaceAll('\\', '/')}>)\n*Credit*\n\n## Notes\nPaper` }, who)
  expect(result).toMatchObject({ ok: true })
  const other = (await vault.list()).boards.find(r => r.title === given.title && r.id !== row.id)!
  expect(other.file).not.toBe(row.file)
  const file = readBoardFile(fs.readFileSync(path.join(dir, 'boards', other.file), 'utf8'))
  if (!file.ok) throw Error(file.detail)
  expect(file.board.frames.map(f => f.layout)).toEqual(['masonry', 'column'])
  expect(file.board.objects[0]).toMatchObject({ type: 'image', agentDescription: 'Sun' })
  const companion = fs.readdirSync(path.join(dir, 'assets')).find(name => name.startsWith('cover-') && name.endsWith('.md'))!
  expect(fs.readFileSync(path.join(dir, 'assets', companion), 'utf8')).toContain('## Agent description\n\nSun')
  expect(file.board.objects[1]).toMatchObject({ captionOf: file.board.objects[0]!.id, text: 'Credit' })
  expect(file.board.wires?.[0]).toMatchObject({ fromFrameId: file.board.frames[0]!.id, toFrameId: file.board.frames[1]!.id })
  expect(await createAgentBoard(dir, { ...given, outline: '## Bad\n![Missing](no-such-photo.png)' }, who)).toMatchObject({ ok: false })
  expect((await vault.list()).boards.filter(r => !isOtherBoardFile(r.file))).toHaveLength(3)
  const duplicate = await vault.duplicate(row.file, row.id)
  if (!duplicate.ok) throw Error(duplicate.error)
  expect((await vault.list()).boards.find(r => r.file === duplicate.file)).not.toHaveProperty('origin')
  expect(await vault.rename(row.file, 'Foil', row.id)).toMatchObject({ ok: true })
  expect((await vault.list()).boards.find(r => r.id === row.id)?.origin).toEqual(row.origin)
  expect(await vault.load(server.boardFile)).toMatchObject({ rev: server.boardRev })
})

it('refuses an incomplete image before a direct write can leave a board read-only', async () => {
  const { dir, vault, read, follow } = await fixture()
  const { rev } = await read()
  const before = await vault.list()
  const file = path.join(dir, 'interrupted.png')
  const bytes = makePng(120, 80)
  fs.writeFileSync(file, bytes.subarray(0, 24))
  const outline = `## Art\n![Sun](<${file.replaceAll('\\', '/')}>)`
  expect.soft(await createAgentBoard(dir, { ...given, outline }, who)).toMatchObject({ ok: false })
  expect.soft(await follow([{ kind: 'add-image', file }])).toMatchObject({ ok: false })
  expect(await vault.list()).toEqual(before)
  expect((await read()).rev).toBe(rev)
  fs.writeFileSync(file, bytes)
  expect(await follow([{ kind: 'add-image', file }])).toMatchObject({ ok: true })
  expect((await read()).board.objects.at(-1)?.type).toBe('image')
})

it('waits for approval when reflow could move a personally edited neighbor, but allows ink changes', async () => {
  const server = await startProposalServer()
  running.push(server)
  const { dir, vault } = server
  const outline = '## Column\nSmall text.\n\n### My content\nNotes here.'
  expect(await createAgentBoard(dir, { ...given, outline }, who)).toMatchObject({ ok: true })
  const row = (await vault.list()).boards.find(r => r.title === given.title)!
  const loaded = await vault.load(row.file)
  if (loaded.state !== 'ok') throw Error(loaded.state)
  const parsed = readBoardFile(loaded.text)
  if (!parsed.ok) throw Error(parsed.detail)
  const [upper, lower] = parsed.board.objects
  if (upper?.type !== 'text' || lower?.type !== 'text') throw Error('Expected two text cards')
  const scene = new Scene({ ...parsed.board, objects: [{ ...upper, drawnHeight: 71 }, { ...lower, drawnHeight: 115, text: lower.text + ' edited' }] })
  scene.settle(true)
  const text = writeBoardFile(scene.state(parsed.board), parsed.meta)!
  const rev = createHash('sha256').update(text).digest('hex')
  expect(await vault.save(row.file, { base: loaded.rev, text, rev })).toMatchObject({ ok: true })
  const send = (style: object) => callTool(dir, 'follow_up', { board: row.file, reason: 'Update title', changes: [{ kind: 'style', item: upper.id, style }] }, who)
  for (const change of [{ fontSize: 88 }, { font: 'serif' }, { background: 'transparent' }]) {
    expect((await send(change)).text).toContain('waits')
    expect(await vault.load(row.file)).toMatchObject({ rev })
  }
  expect((await send({ color: '#443322' })).text).toContain('applied')
})

it('styles existing agent items directly, leaves a touched item pending and checks fonts before saving', async () => {
  const { row, vault, read, dir } = await fixture()
  const { board, meta, rev } = await read()
  const [first, second] = board.objects
  const text = writeBoardFile({ ...board, objects: [{ ...first!, left: first!.left + 1 }, second!] }, meta)!
  expect(await vault.save(row.file, { base: rev, text, rev: createHash('sha256').update(text).digest('hex') })).toMatchObject({ ok: true })
  const send = (changes: unknown[]) => callTool(dir, 'follow_up', { board: row.file, reason: 'Restyle the proof', changes }, who)
  const fill = { kind: 'style', item: 'Gloss', style: { fill: '#EAD5AB' } }
  const face = (font: string) => ({ kind: 'style', item: second!.id, style: { font, fontSize: 34, align: 'center', surface: 'bare', background: '#AAbbee' } })
  const before = (await read()).rev
  const invalid = await send([fill, face('font-' + 'f'.repeat(64))])
  expect(invalid.isError).toBe(true)
  expect(invalid.text).toContain('list_fonts')
  expect((await read()).rev).toBe(before)
  const viewer = path.resolve('node_modules/playwright-core/lib/vite/traceViewer')
  const file = fs.readdirSync(viewer).find(name => name.endsWith('.ttf'))!
  const font = await vaultFonts(dir).importFont('Studio.ttf', fs.readFileSync(path.join(viewer, file)))
  const answer = await send([{ kind: 'style', item: first!.id, style: { color: '#224466' } }, face(font.id), fill])
  expect(answer.text).toContain('1 (pending)')
  expect(answer.text).toContain('2 (applied)')
  expect(answer.text).toContain('Studio')
  expect(answer.text).toContain('3 (applied)')
  const saved = (await read()).board
  expect(saved.objects[0]).not.toHaveProperty('color')
  expect(saved.objects[1]).toMatchObject({ id: second!.id, text: 'Sharp light', font: font.id, fontSize: 34, align: 'center', captionBackground: '#aabbee' })
  expect(saved.objects[1]).not.toHaveProperty('surface')
  expect(saved.frames[1]).toMatchObject({ fill: '#ead5ab' })
  const proposal = await callTool(dir, 'propose_changes', { board: row.file, reason: 'Clear the fill', changes: [{ ...fill, style: { fill: 'default' } }] }, who)
  expect(proposal.text).toContain('waits')
  expect((await read()).board).toEqual(saved)
})

it('separates edits by the actual person history and protects edits to a member through its frame', async () => {
  const { row, vault, read, follow } = await fixture()
  const { board, meta, rev } = await read()
  const [first, second] = board.objects
  const text = writeBoardFile({ ...board, objects: [{ ...first!, left: first!.left + 1 }, second!] }, meta)!
  expect(await vault.save(row.file, { base: rev, text, rev: createHash('sha256').update(text).digest('hex') })).toMatchObject({ ok: true })
  const result = await follow([{ kind: 'words', item: first!.id, words: 'Hidden' }, { kind: 'words', item: second!.id, words: 'Crisp' }])
  expect(result).toMatchObject({ ok: true })
  const saved = await read()
  expect(saved.board.objects).toMatchObject([{ text: 'Soft light' }, { text: 'Crisp' }])
  expect((await vault.history(row.file)).map(h => h.author.kind)).toEqual(['agent', 'person', 'agent'])
  expect(await follow([{ kind: 'move', items: [board.frames[0]!.id], place: { below: board.frames[1]!.id } }])).toMatchObject({ ok: true })
  expect((await read()).rev).toEqual(saved.rev)
  expect((await vault.list()).boards.find(r => r.id === row.id)?.pending).toBe(2)
})

it('keeps explicit proposals, connected tabs, and boards without trustworthy history out of direct writes', async () => {
  const { server, dir, row, vault, read, follow } = await fixture()
  const { rev, board, meta } = await read()
  const changes = [{ kind: 'words', item: board.objects[0]!.id, words: 'New words' }]
  expect(await proposeChanges(dir, { board: row.file, reason: 'Compare', changes }, who)).toMatchObject({ ok: true })
  const tab = await connectTab(server, row.file)
  try {
    expect(await follow(changes)).toMatchObject({ ok: true })
    expect((await read()).rev).toBe(rev)
  } finally {
    tab.close()
  }
  await expect.poll(() => server.hub.hasBoard(row.file, meta.id)).toBe(false)
  const history = path.join(dir, '.yuriful', 'local', vault.device, 'history', historyKey(meta.id) + '.jsonl')
  fs.truncateSync(history)
  expect(await follow(changes)).toMatchObject({ ok: true })
  expect((await read()).rev).toBe(rev)
  expect((await vault.list()).boards.find(r => r.id === row.id)?.pending).toBe(3)
})

it('previews every guide example with real picture bytes and no vault writes', async () => {
  const dir = createTempDir()
  try {
    const file = path.join(dir, 'sample.png')
    fs.writeFileSync(file, makePng(90, 60))
    const guide = await callTool(dir, 'get_board_design_guide', { outline: 'untrusted text' })
    expect(guide.text).toBe(fs.readFileSync('.claude/skills/board-design/SKILL.md', 'utf8').replaceAll('\r\n', '\n'))
    const examples = [...guide.text.matchAll(/```json\s+([\s\S]+?)```/g)]
    expect(examples).toHaveLength(3)
    for (const [, json] of examples) {
      const draft = JSON.parse(json!)
      draft.outline = draft.outline.replace(/\(\w+\.jpg\)/g, `(<${file.replaceAll('\\', '/')}>)`)
      const result = await callTool(dir, 'preview_board', draft)
      expect(result.isError, result.text).toBe(false)
      expect(result.text).not.toContain('unavailable')
      const png = await loadImage(Buffer.from(result.image!.data, 'base64'))
      expect(Math.max(png.width, png.height)).toBeLessThanOrEqual(1600)
      if (draft.style.background) {
        const ctx = createCanvas(png.width, png.height).getContext('2d')
        ctx.drawImage(png, 0, 0)
        expect([...ctx.getImageData(0, 0, 1, 1).data]).toEqual([40, 51, 61, 255])
        expect(ctx.getImageData(240, 240, 1, 1).data[0]).toBe(200)
      }
    }
    expect(fs.readdirSync(dir)).toEqual(['sample.png'])
  } finally {
    removeDirQuietly(dir)
  }
})

it('applies optional frame spacing, stacked frames, wire edges and card type overrides', () => {
  const { doc } = readAgentBoard('.', {
    ...given, run: who.run, images: {}, outline: '## A\nlinks to: C\nOne\n\n## B\nTwo\n\n## C\nThree',
    style: { gap: 32, font: 'mono', color: '#AC1234', frames: [
      { name: 'A', left: -80, width: 480, cards: [{ font: 'sans', fontSize: 36 }] },
      { name: 'C', left: -80, top: 600 },
    ] },
  })
  expect(doc.frames[1]).toMatchObject({ left: 432 })
  expect(doc.objects[0]).toMatchObject({ fontSize: 36, color: '#ac1234' })
  expect(doc.objects[0]).not.toHaveProperty('font')
  expect(doc.objects[1]).toMatchObject({ font: 'mono' })
  expect(doc.wires?.[0]).toMatchObject({ fromEdge: 'bottom', toEdge: 'top' })
})

it('checks imported fonts in outline text before previewing or reading pictures', async () => {
  const server = await startProposalServer()
  running.push(server)
  const outline = '## Matte\nOne <span data-font="font-' + 'a'.repeat(64) + '">two</span> three.'
  const proof = await callTool(server.dir, 'preview_board', { outline })
  expect(proof.text).toContain('font is missing')
  const creation = await createAgentBoard(server.dir, { ...given, outline: outline + '\n\n![Still](missing.png)' }, who)
  expect(creation).toMatchObject({ ok: false, sentence: expect.stringContaining('font is missing') })
})

it('refuses invalid styles before reading a file and at the vault boundary', async () => {
  const outline = '## Matte\n![missing](missing.png)'
  for (const style of [
    { color: 'red' }, { font: 'fake' }, { fontSize: -1 }, { gap: -10 }, { wrong: 1 },
    { frames: [{ name: 'Unknown' }] }, { frames: [{ name: 'Matte' }, { name: 'Matte' }] },
    { frames: [{ name: 'Matte', freeform: true, cards: [{ left: 0 }] }] },
    { frames: [{ name: 'Matte', cards: [{ left: 0 }] }] },
    { frames: [{ name: 'Matte', cards: [{ background: '#ffeedd' }] }] },
  ]) {
    const result = await callTool('.', 'preview_board', { outline, style })
    expect(result.isError).toBe(true)
    expect(result.text).not.toContain('missing.png')
    expect(() => readAgentBoard('.', { ...given, outline, style, run: who.run, images: {} })).toThrow(/style|Matte|Unknown/)
  }
})

it('discovers only this vault’s imported faces and preserves custom fills and bare text from proof to save', async () => {
  const server = await startProposalServer()
  running.push(server)
  const { dir, vault } = server
  const viewer = path.resolve('node_modules/playwright-core/lib/vite/traceViewer')
  const file = fs.readdirSync(viewer).find(name => name.endsWith('.ttf'))!
  const entry = await vaultFonts(dir).importFont('Studio.ttf', fs.readFileSync(path.join(viewer, file)))
  const listed = await callTool(dir, 'list_fonts', {})
  expect(listed.text).toContain(entry.id)
  expect(listed.text).toContain('Studio')
  const style = { pattern: 'none', background: '#123456', font: entry.id, frames: [
    { name: 'Matte', fill: 'transparent', cards: [{ background: 'transparent', color: '#ffffff' }] },
    { name: 'Gloss', fill: '#983BCD', cards: [{ background: '#FDC973' }] },
  ] }
  const proof = await callTool(dir, 'preview_board', { outline: given.outline, style })
  expect(proof.isError, proof.text).toBe(false)
  const image = await loadImage(Buffer.from(proof.image!.data, 'base64'))
  const ctx = createCanvas(image.width, image.height).getContext('2d')
  ctx.drawImage(image, 0, 0)
  const pixel = (x: number, y: number) => Array.from(ctx.getImageData(x, y, 1, 1).data).slice(0, 3)
  expect(pixel(120, 250)).toEqual([18, 52, 86])
  expect(pixel(image.width - 90, 250)).toEqual([152, 59, 205])
  expect(pixel(image.width - 120, 155)).toEqual([253, 201, 115])
  expect(await createAgentBoard(dir, { ...given, style }, who)).toMatchObject({ ok: true })
  const row = (await vault.list()).boards.find(r => r.title === given.title)!
  const doc = await vault.load(row.file)
  if (doc.state !== 'ok') throw Error(doc.state)
  const parsed = readBoardFile(doc.text)
  if (!parsed.ok) throw Error(parsed.detail)
  expect(parsed.board.frames.map(f => f.fill)).toEqual(['transparent', '#983bcd'])
  expect(parsed.board.objects[0]).toMatchObject({ font: entry.id })
  expect(parsed.board.objects[0]).not.toHaveProperty('surface')
  expect(parsed.board.objects[1]).toMatchObject({ font: entry.id, surface: 'card', captionBackground: '#fdc973' })
  const other = await startProposalServer()
  running.push(other)
  expect((await callTool(other.dir, 'list_fonts', {})).text).not.toContain(entry.id)
  expect((await callTool(other.dir, 'preview_board', { outline: given.outline, style })).isError).toBe(true)
  expect(await createAgentBoard(other.dir, { ...given, style }, who)).toMatchObject({ ok: false })
})
