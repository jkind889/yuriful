// @vitest-environment node
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { IDBFactory } from 'fake-indexeddb'
import { expect, it, vi } from 'vitest'
import { vaultFonts } from '../../server/vaultFonts.ts'
import { createEmptyDoc } from '../model/doc.ts'
import { FONT_MAX_BYTES, type LibraryFont } from '../model/fontLibrary.ts'
import { ABSENT, IndexedDbBoardStore, VaultElsewhereError, type BoardStore } from './boardStore.ts'
import { firstCopy } from './firstCopy.ts'
import { HttpBoardStore } from './httpBoardStore.ts'
import { withVault } from './vaultRules.testkit.ts'

/** sfnt directory and table envelopes only. Decoding the outlines belongs to the editor. */
function sfnt(otf = false, variant = 0) {
  const tags = ['head', 'hhea', 'hmtx', 'maxp', 'cmap', 'name', ...(otf ? ['CFF '] : ['glyf', 'loca'])]
  const start = 12 + tags.length * 16
  const bytes = new Uint8Array(start + tags.length * 64)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, otf ? 0x4f54544f : 0x10000)
  view.setUint16(4, tags.length)
  tags.forEach((tag, i) => {
    const pos = 12 + i * 16
    bytes.set(new TextEncoder().encode(tag), pos)
    view.setUint32(pos + 8, start + i * 64)
    view.setUint32(pos + 12, 64)
  })
  view.setUint32(start + 12, 0x5f0f3cf5)
  bytes[bytes.length - 1] = variant
  return bytes
}

it('keeps fonts outside the board database, preserves the first label across tabs and returns only copies', async () => {
  const factory = new IDBFactory()
  const a = new IndexedDbBoardStore(factory).fonts
  const b = new IndexedDbBoardStore(factory).fonts
  expect(await a.list()).toEqual([])
  expect(await factory.databases()).toEqual([])
  const bytes = sfnt()
  const [one, two] = await Promise.all([a.importFont('First.TTF', bytes), b.importFont('Second.ttf', bytes)])
  expect(one).toEqual(two)
  expect(one.id).toBe('font-' + createHash('sha256').update(bytes).digest('hex'))
  expect(await b.list()).toEqual([one])
  expect((await factory.databases()).map((d) => d.name)).toEqual(['yuriful-fonts'])
  bytes.fill(0)
  const returned = await a.read(one.id)
  returned.fill(0)
  expect(await b.read(one.id)).toEqual(sfnt())
  expect(await new IndexedDbBoardStore(new IDBFactory()).fonts.list()).toEqual([])
})

it('shares one library between HTTP board stores and direct vault access across restarts', async () => {
  await withVault('fonts-', undefined, async (h) => {
    const fonts = h.store().fonts!
    const otf = sfnt(true)
    const saved = await fonts.importFont('Été.01.OTF', otf)
    expect(saved.name).toBe('Été.01')
    expect(await vaultFonts(h.folder).importFont('Another.otf', otf)).toEqual(saved)
    const other = await vaultFonts(h.folder).importFont('Été.01.ttf', sfnt())
    expect(other.id).not.toBe(saved.id)
    await h.stop()
    await h.start()
    expect(await h.store().fonts!.list()).toEqual(expect.arrayContaining([saved, other]))
    expect(await fonts.read(saved.id)).toEqual(otf)
    fs.writeFileSync(path.join(h.folder, 'fonts', saved.id, 'font.otf'), sfnt(true, 1))
    await expect(fonts.read(saved.id)).rejects.toThrow()
    await expect(fonts.importFont('again.otf', otf)).rejects.toThrow()
    expect(await fonts.read(other.id)).toEqual(sfnt())
  })
})

it('refuses an unauthenticated request and a stale folder key on every font operation', async () => {
  await withVault('fonts-', undefined, async (h) => {
    const stale = new HttpBoardStore({ baseUrl: h.url, token: h.token, vault: { key: 'wrong', folder: 'old' } }).fonts
    expect((await fetch(h.url + '/api/fonts')).status).toBe(401)
    await expect(stale.importFont('a.ttf', sfnt())).rejects.toBeInstanceOf(VaultElsewhereError)
    await expect(stale.list()).rejects.toBeInstanceOf(VaultElsewhereError)
    await expect(stale.read(`font-${'a'.repeat(64)}`)).rejects.toBeInstanceOf(VaultElsewhereError)
    expect(fs.existsSync(path.join(h.folder, 'fonts'))).toBe(false)
  })
})

it('rejects paths, unsupported files, truncated and overlapping tables and oversized uploads before writing', async () => {
  await withVault('fonts-', undefined, async (h) => {
    const overlap = sfnt()
    new DataView(overlap.buffer).setUint32(36, new DataView(overlap.buffer).getUint32(20))
    for (const fonts of [vaultFonts(h.folder), new IndexedDbBoardStore(new IDBFactory()).fonts]) {
      await expect(fonts.read('font-../../x')).rejects.toThrow()
      await expect(fonts.importFont('../bad.ttf', sfnt())).rejects.toThrow()
      await expect(fonts.importFont('bad.woff', sfnt())).rejects.toThrow()
      await expect(fonts.importFont('bad.ttf', sfnt().slice(0, -1))).rejects.toThrow()
      await expect(fonts.importFont('bad.ttf', overlap)).rejects.toThrow()
      await expect(fonts.importFont('bad.otf', new Uint8Array(FONT_MAX_BYTES + 1))).rejects.toThrow('16 MB')
    }
    const post = (body: Uint8Array<ArrayBuffer>) => fetch(h.url + '/api/fonts', {
      method: 'POST', headers: { Authorization: 'Bearer ' + h.token, 'X-Yuriful-Name': 'a.ttf' }, body,
    })
    expect((await post(overlap)).status).toBe(400)
    expect((await post(new Uint8Array(FONT_MAX_BYTES + 1))).status).toBe(413)
    expect(fs.existsSync(path.join(h.folder, 'fonts'))).toBe(false)
    const outside = path.join(h.folder, 'outside')
    fs.mkdirSync(outside)
    fs.symlinkSync(outside, path.join(h.folder, 'fonts'), 'junction')
    await expect(h.store().fonts!.importFont('a.ttf', sfnt())).rejects.toThrow()
    expect(fs.readdirSync(outside)).toEqual([])
  })
})

it('copies only referenced fonts before the board, and refuses to mark a copy when one is missing', async () => {
  const source = new IndexedDbBoardStore(new IDBFactory()).fonts
  const target = new IndexedDbBoardStore(new IDBFactory()).fonts
  const base = await source.importFont('Base.ttf', sfnt())
  const span = await source.importFont('Span.otf', sfnt(true))
  const nested = await source.importFont('Nested.ttf', sfnt(false, 1))
  await source.importFont('Unused.ttf', sfnt(false, 2))
  const doc = createEmptyDoc()
  const card = { type: 'text' as const, id: 'card', text: 'Hi', fontSize: 14, width: 120, left: 0, top: 0, angle: 0 }
  const run = (font: LibraryFont) => ({ text: 'Hi', font: font.id })
  // Supply the loaded record directly to exercise the copy independently of document parsing.
  doc.objects.push(
    { ...card, font: base.id, spans: [{ start: 0, end: 1, font: span.id }] },
    { ...card, id: 'rich', blocks: [{ type: 'blockquote', blocks: [{ type: 'bulletList', items: [
      { blocks: [{ type: 'paragraph', content: [run(nested)] }] },
    ] }] }] },
  )
  const browser: BoardStore = {
    fonts: source, load: async () => ({ doc, assets: new Map(), token: ABSENT }),
    save: async () => { throw Error('Unexpected save') }, pruneAssets: async () => {},
  }
  const atSave: LibraryFont[][] = []
  const save = vi.fn(async () => {
    atSave.push(await target.list())
    return { kind: 'rev' as const, rev: 'saved' }
  })
  const opts = { folder: 'Test', vault: { ...browser, fonts: target, save }, browser: async () => browser, marks: { setItem: vi.fn() }, decode: async () => {} }
  expect((await firstCopy(opts)).kind).toBe('copied')
  expect(atSave).toEqual([[base, nested, span]])
  vi.spyOn(source, 'read').mockRejectedValueOnce(new Error('Missing font'))
  expect((await firstCopy(opts)).kind).toBe('blocked')
  expect(save).toHaveBeenCalledTimes(1)
  expect(opts.marks.setItem).toHaveBeenCalledTimes(1)
})
