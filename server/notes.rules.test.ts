// @vitest-environment node
/// <reference types="node" />
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { NoteStore, normalizeNotePath, noteRevision } from './notes.ts'
import { holdExclusively, removeDir, sha, tempDir } from './testing.ts'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) removeDir(d)
})

function makeVault(): { root: string; outside: string; store: NoteStore } {
  const parent = tempDir('yuriful-notes-')
  dirs.push(parent)
  const root = path.join(parent, 'vault')
  const outside = path.join(parent, 'outside')
  fs.mkdirSync(root, { recursive: true })
  fs.mkdirSync(outside, { recursive: true })
  const store = new NoteStore({ folder: root, device: 'test-pc', busyWaitMs: 250 })
  return { root, outside, store }
}

/** Creates a directory link that works on Windows without elevation (junction) and on POSIX (dir symlink). */
function linkDir(target: string, linkPath: string): void {
  fs.symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir')
}

describe('N12: strict note path safety and normalization', () => {
  it('accepts clean flat and nested forward-slash .md paths', () => {
    expect(normalizeNotePath('Pressing notes.md')).toEqual({ ok: true, path: 'Pressing notes.md' })
    expect(normalizeNotePath('albums/Sleeve notes.md')).toEqual({ ok: true, path: 'albums/Sleeve notes.md' })
    expect(normalizeNotePath('albums/2026/日本語のメモ.md')).toEqual({ ok: true, path: 'albums/2026/日本語のメモ.md' })
  })

  it('rejects empty, traversal, absolute, backslash, drive-letter, hidden, non-.md, reserved, and control-char paths', () => {
    const bad = [
      '',
      '   ',
      '../secret.md',
      'albums/../../secret.md',
      'albums/../note.md',
      './note.md',
      '/etc/passwd.md',
      '/Pressing notes.md',
      'Pressing notes.md/',
      'albums//note.md',
      'albums\\note.md',
      '..\\secret.md',
      'C:/secret.md',
      'C:secret.md',
      '.hidden.md',
      '.git/config.md',
      '.yuriful/notes.md',
      'albums/.secret/note.md',
      'note.txt',
      'note.html',
      'note.svg',
      'note.md.bak',
      'README',
      'CON.md',
      'albums/NUL.md',
      'note\0.md',
      'note\n.md',
      'bad:name.md',
      'bad?.md',
      'trailing-space .md',
      'trailing-dot..md',
    ]
    for (const raw of bad) {
      const res = normalizeNotePath(raw)
      expect(res.ok, `expected rejection for ${JSON.stringify(raw)}`).toBe(false)
      if (!res.ok) expect(res.error).toBe('bad-path')
    }
  })

  it('refuses traversal and non-.md paths across read, create, save, rename, and delete', async () => {
    const { store } = makeVault()
    expect(await store.readNote('../secret.md')).toMatchObject({ ok: false, error: 'bad-path' })
    expect(await store.readNote('/abs/secret.md')).toMatchObject({ ok: false, error: 'bad-path' })
    expect(await store.readNote('note.txt')).toMatchObject({ ok: false, error: 'bad-path' })
    expect(await store.readNote('.hidden.md')).toMatchObject({ ok: false, error: 'bad-path' })
    expect(await store.createNote({ name: '../secret', content: 'x' })).toMatchObject({ ok: false, error: 'bad-path' })
    expect(await store.createNote({ name: '../secret', content: 'x', unique: true })).toMatchObject({ ok: false, error: 'bad-path' })
    expect(await store.createNote({ name: '.hidden', content: 'x' })).toMatchObject({ ok: false, error: 'bad-path' })
    expect(await store.createNote({ name: 'C:\\evil', content: 'x' })).toMatchObject({ ok: false, error: 'bad-path' })
    expect(await store.saveNote('../secret.md', 'x', sha(''))).toMatchObject({ ok: false, error: 'bad-path' })
    expect(await store.renameNote('a.md', '../escape.md')).toMatchObject({ ok: false, error: 'bad-path' })
    expect(await store.renameNote('a.md', 'b.txt')).toMatchObject({ ok: false, error: 'bad-path' })
    expect(await store.deleteNote('../secret.md')).toMatchObject({ ok: false, error: 'bad-path' })
    expect(await store.restoreNote('../evil')).toMatchObject({ ok: false, error: 'bad-path' })
  })

  it('blocks symlink / junction escapes outside notes/ on read, create, save, rename, delete, and list', async () => {
    const { root, outside, store } = makeVault()
    const notesDir = path.join(root, 'notes')
    fs.mkdirSync(notesDir, { recursive: true })
    fs.writeFileSync(path.join(outside, 'secret.md'), '# Top secret\n', 'utf8')
    linkDir(outside, path.join(notesDir, 'escape'))

    // Listing skips escaping symlinked folders completely
    const listed = await store.listNotes()
    expect(listed.notes).toEqual([])

    // Reading, saving, creating, renaming, deleting through the symlinked folder are all refused
    expect(await store.readNote('escape/secret.md')).toMatchObject({ ok: false, error: 'bad-path' })
    expect(await store.createNote({ name: 'escape/pwn', content: 'hi' })).toMatchObject({ ok: false, error: 'bad-path' })
    expect(await store.saveNote('escape/secret.md', 'hacked', sha('# Top secret\n'))).toMatchObject({ ok: false, error: 'bad-path' })
    expect(await store.deleteNote('escape/secret.md')).toMatchObject({ ok: false, error: 'bad-path' })

    const leg = await store.createNote({ name: 'Legit', content: 'hello' })
    expect(leg.ok).toBe(true)
    expect(await store.renameNote('Legit.md', 'escape/moved.md')).toMatchObject({ ok: false, error: 'bad-path' })

    // Outside file must remain untouched
    expect(fs.readFileSync(path.join(outside, 'secret.md'), 'utf8')).toBe('# Top secret\n')

    // Also test a direct file symlink if the OS permits creating one
    const fileLink = path.join(notesDir, 'direct-link.md')
    let fileLinkCreated = false
    try {
      fs.symlinkSync(path.join(outside, 'secret.md'), fileLink, 'file')
      fileLinkCreated = true
    } catch {
      /* Windows without Developer Mode / admin cannot create file symlinks */
    }
    if (fileLinkCreated) {
      expect(await store.readNote('direct-link.md')).toMatchObject({ ok: false, error: 'bad-path' })
      expect((await store.listNotes()).notes.map((n) => n.path)).toEqual(['Legit.md'])
    }
  })
})

describe('N12 / T1 / T8: note creation, listing, reading, and SHA-256 revision saving', () => {
  it('lists empty notes cleanly before notes/ exists, then lists nested .md files sorted most recently modified first', async () => {
    const { root, store } = makeVault()
    expect(await store.listNotes()).toEqual({ notes: [], deleted: [] })

    const a = await store.createNote({ name: 'Pressing notes', content: '## Pressing notes\nTest pressing due Friday\n' })
    const b = await store.createNote({ name: 'albums/Sleeve notes', content: '\n\nWarm matte stock\n' })
    expect(a.ok && b.ok).toBe(true)

    // Hidden and non-markdown files inside notes/ are ignored
    fs.writeFileSync(path.join(root, 'notes', '.hidden.md'), 'secret', 'utf8')
    fs.writeFileSync(path.join(root, 'notes', 'readme.txt'), 'not md', 'utf8')
    fs.mkdirSync(path.join(root, 'notes', '.git'), { recursive: true })
    fs.writeFileSync(path.join(root, 'notes', '.git', 'head.md'), 'ignored', 'utf8')

    // Set deterministic mtimes: b newer than a
    const tOld = new Date('2026-12-01T10:00:00Z')
    const tNew = new Date('2026-12-05T10:00:00Z')
    fs.utimesSync(path.join(root, 'notes', 'Pressing notes.md'), tOld, tOld)
    fs.utimesSync(path.join(root, 'notes', 'albums', 'Sleeve notes.md'), tNew, tNew)

    const listed = await store.listNotes()
    expect(listed.notes.map((n) => n.path)).toEqual(['albums/Sleeve notes.md', 'Pressing notes.md'])
    expect(listed.notes[0]?.firstLine).toBe('Warm matte stock')
    expect(listed.notes[1]?.firstLine).toBe('Pressing notes')
    expect(listed.notes[0]?.size).toBe(Buffer.byteLength('\n\nWarm matte stock\n', 'utf8'))

    // Tie-break by path ascending when modifiedAt matches
    fs.utimesSync(path.join(root, 'notes', 'Pressing notes.md'), tNew, tNew)
    const tied = await store.listNotes()
    expect(tied.notes.map((n) => n.path)).toEqual(['Pressing notes.md', 'albums/Sleeve notes.md'])
  })

  it('creates flat notes by default, refuses case-insensitive collisions unless unique: true, and picks 2, 3, ...', async () => {
    const { store } = makeVault()
    const first = await store.createNote({ name: 'Sleeve ideas', content: 'First' })
    expect(first).toMatchObject({ ok: true, path: 'Sleeve ideas.md', revision: noteRevision('First') })

    // Case-insensitive collision refused when unique is omitted/false
    expect(await store.createNote({ name: 'sleeve ideas', content: 'Dup' })).toEqual({
      ok: false,
      error: 'exists',
      path: 'sleeve ideas.md',
    })
    expect(await store.createNote({ name: 'SLEEVE IDEAS.md', content: 'Dup', unique: false })).toEqual({
      ok: false,
      error: 'exists',
      path: 'SLEEVE IDEAS.md',
    })

    // unique: true picks next free case-insensitive name
    const second = await store.createNote({ name: 'Sleeve ideas', content: 'Second', unique: true })
    expect(second).toMatchObject({ ok: true, path: 'Sleeve ideas 2.md', revision: noteRevision('Second') })

    const third = await store.createNote({ name: 'sleeve ideas', content: 'Third', unique: true })
    expect(third).toMatchObject({ ok: true, path: 'sleeve ideas 3.md', revision: noteRevision('Third') })
  })

  it('reads exact UTF-8 bytes & SHA-256 revision, saves atomically, and detects outside conflicts via baseRevision', async () => {
    const { root, store } = makeVault()
    expect(await store.readNote('Missing.md')).toEqual({ ok: false, error: 'not-found', path: 'Missing.md' })

    const initial = 'Line 1\r\nLine 2\r\n'
    const created = await store.createNote({ name: 'Pressing notes', content: initial })
    expect(created.ok).toBe(true)
    if (!created.ok) return

    const read1 = await store.readNote('Pressing notes.md')
    expect(read1).toMatchObject({
      ok: true,
      path: 'Pressing notes.md',
      content: initial,
      revision: sha(initial),
      size: Buffer.byteLength(initial, 'utf8'),
    })

    // Valid save with matching baseRevision succeeds
    const updated = 'Line 1\r\nLine 2 edited\r\n'
    const saved = await store.saveNote('Pressing notes.md', updated, created.revision)
    expect(saved).toMatchObject({ ok: true, path: 'Pressing notes.md', revision: sha(updated) })
    expect(fs.readFileSync(path.join(root, 'notes', 'Pressing notes.md'), 'utf8')).toBe(updated)

    // External modification changes disk bytes
    const external = 'Changed by Obsidian\n'
    fs.writeFileSync(path.join(root, 'notes', 'Pressing notes.md'), external, 'utf8')

    // Stale save is refused with conflict carrying latest content & revision, leaving file intact
    const stale = await store.saveNote('Pressing notes.md', 'My stale write', created.revision)
    expect(stale).toEqual({
      ok: false,
      error: 'conflict',
      path: 'Pressing notes.md',
      content: external,
      revision: sha(external),
    })
    expect(fs.readFileSync(path.join(root, 'notes', 'Pressing notes.md'), 'utf8')).toBe(external)

    // Saving a deleted file returns not-found
    fs.rmSync(path.join(root, 'notes', 'Pressing notes.md'))
    expect(await store.saveNote('Pressing notes.md', 'Back', sha(external))).toEqual({
      ok: false,
      error: 'not-found',
      path: 'Pressing notes.md',
    })
  })

  it('refuses with busy on Windows when a note file is exclusively held (read, save, rename, delete)', async ({ skip }) => {
    if (process.platform !== 'win32') skip('exclusive file lock refusal is Windows-specific')
    const { root, store } = makeVault()
    const created = await store.createNote({ name: 'Locked', content: 'Original' })
    expect(created.ok).toBe(true)
    if (!created.ok) return

    const abs = path.join(root, 'notes', 'Locked.md')
    const release = await holdExclusively(abs)
    try {
      expect(await store.readNote('Locked.md')).toEqual({ ok: false, error: 'busy', path: 'Locked.md' })
      expect(await store.saveNote('Locked.md', 'New', created.revision)).toEqual({ ok: false, error: 'busy', path: 'Locked.md' })
      expect(await store.renameNote('Locked.md', 'Moved.md')).toEqual({ ok: false, error: 'busy', path: 'Locked.md' })
      expect(await store.deleteNote('Locked.md')).toEqual({ ok: false, error: 'busy', path: 'Locked.md' })
    } finally {
      await release()
    }

    // Once released, reading and saving work normally and content is intact
    const after = await store.readNote('Locked.md')
    expect(after).toMatchObject({ ok: true, content: 'Original', revision: created.revision })

    // A non-exclusive read handle also blocks atomic replace over the target on Windows (Spike 0 S2) -> busy
    const fd = fs.openSync(abs, 'r')
    try {
      expect(await store.saveNote('Locked.md', 'Updated while open', created.revision)).toEqual({
        ok: false,
        error: 'busy',
        path: 'Locked.md',
      })
    } finally {
      fs.closeSync(fd)
    }
    expect(fs.readFileSync(abs, 'utf8')).toBe('Original')
  })
})

describe('T7 / T9 / T10: rename, delete-to-bin, restore, and own-write reporting', () => {
  it('T9: renames notes, refuses case-insensitive collisions, allows case-only rename, and invokes onBoardsUpdate hook', async () => {
    const { root, store } = makeVault()
    await store.createNote({ name: 'Alpha', content: 'Alpha body' })
    await store.createNote({ name: 'Beta', content: 'Beta body' })

    // Missing source -> not-found
    expect(await store.renameNote('Ghost.md', 'New.md')).toEqual({ ok: false, error: 'not-found', path: 'Ghost.md' })

    // Case-insensitive collision -> exists
    expect(await store.renameNote('Alpha.md', 'beta.md')).toEqual({ ok: false, error: 'exists', path: 'beta.md' })
    expect(fs.readFileSync(path.join(root, 'notes', 'Beta.md'), 'utf8')).toBe('Beta body')

    // Case-only rename of the same file succeeds
    const updates: Array<[string, string]> = []
    const caseRes = await store.renameNote('Alpha.md', 'alpha.md', (from, to) => {
      updates.push([from, to])
    })
    expect(caseRes).toEqual({ ok: true, from: 'Alpha.md', to: 'alpha.md' })
    expect(updates).toEqual([['Alpha.md', 'alpha.md']])
    expect(fs.readdirSync(path.join(root, 'notes'))).toContain('alpha.md')

    // Rename into a new nested subdirectory creates parent dir and calls hook
    const nested = await store.renameNote('alpha.md', 'albums/Alpha Final.md', (from, to) => {
      updates.push([from, to])
    })
    expect(nested).toEqual({ ok: true, from: 'alpha.md', to: 'albums/Alpha Final.md' })
    expect(updates).toEqual([
      ['Alpha.md', 'alpha.md'],
      ['alpha.md', 'albums/Alpha Final.md'],
    ])
    expect(await store.readNote('albums/Alpha Final.md')).toMatchObject({ ok: true, content: 'Alpha body' })
  })

  it('T9 regression: refuses rename when foldCase matches a distinct existing file (Straße.md vs Strasse.md)', async () => {
    const { root, store } = makeVault()
    const notesDir = path.join(root, 'notes')
    fs.mkdirSync(notesDir, { recursive: true })
    const sharpS = path.join(notesDir, 'Straße.md')
    const doubleS = path.join(notesDir, 'Strasse.md')
    fs.writeFileSync(sharpS, 'Straße original body\n', 'utf8')
    fs.writeFileSync(doubleS, 'Strasse distinct body\n', 'utf8')

    // Confirm the filesystem keeps both as distinct files
    const stA = fs.statSync(sharpS, { bigint: true })
    const stB = fs.statSync(doubleS, { bigint: true })
    expect(stA.ino).not.toBe(stB.ino)

    // Renaming Straße.md -> Strasse.md must refuse with exists and leave both files untouched
    expect(await store.renameNote('Straße.md', 'Strasse.md')).toEqual({
      ok: false,
      error: 'exists',
      path: 'Strasse.md',
    })
    expect(fs.readFileSync(sharpS, 'utf8')).toBe('Straße original body\n')
    expect(fs.readFileSync(doubleS, 'utf8')).toBe('Strasse distinct body\n')

    // Reverse direction must also refuse and leave both untouched
    expect(await store.renameNote('Strasse.md', 'Straße.md')).toEqual({
      ok: false,
      error: 'exists',
      path: 'Straße.md',
    })
    expect(fs.readFileSync(sharpS, 'utf8')).toBe('Straße original body\n')
    expect(fs.readFileSync(doubleS, 'utf8')).toBe('Strasse distinct body\n')
  })

  it('T9 regression: rolls back disk rename and returns typed refusal when onBoardsUpdate throws or refuses', async () => {
    const { root, store } = makeVault()
    const created = await store.createNote({ name: 'Hook original', content: 'Keep intact\n' })
    expect(created.ok).toBe(true)

    const origAbs = path.join(root, 'notes', 'Hook original.md')
    const renamedAbs = path.join(root, 'notes', 'Hook renamed.md')

    // Hook throws a plain error -> rolled back on disk + typed cannot-write refusal
    const thrownRes = await store.renameNote('Hook original.md', 'Hook renamed.md', () => {
      throw new Error('board held')
    })
    expect(thrownRes).toMatchObject({
      ok: false,
      error: 'cannot-write',
      message: 'board held',
    })
    expect(fs.existsSync(origAbs)).toBe(true)
    expect(fs.existsSync(renamedAbs)).toBe(false)
    expect(fs.readFileSync(origAbs, 'utf8')).toBe('Keep intact\n')

    // Hook returns typed busy refusal -> rolled back on disk + typed busy refusal
    const busyRes = await store.renameNote('Hook original.md', 'Hook renamed.md', () => ({
      ok: false,
      error: 'busy',
      message: 'board file locked',
    }))
    expect(busyRes).toEqual({
      ok: false,
      error: 'busy',
      path: 'Hook original.md',
      message: 'board file locked',
    })
    expect(fs.existsSync(origAbs)).toBe(true)
    expect(fs.existsSync(renamedAbs)).toBe(false)
    expect(fs.readFileSync(origAbs, 'utf8')).toBe('Keep intact\n')

    // If a new file arrives at the old path while the hook is pending and fails, rollback never overwrites it
    const collisionRes = await store.renameNote('Hook original.md', 'Hook renamed.md', () => {
      fs.writeFileSync(origAbs, 'Brand new note at old path\n', 'utf8')
      return { ok: false, error: 'busy', message: 'board file locked' }
    })
    expect(collisionRes).toMatchObject({ ok: false, error: 'busy' })
    expect(fs.readFileSync(origAbs, 'utf8')).toBe('Brand new note at old path\n')
    expect(fs.readFileSync(renamedAbs, 'utf8')).toBe('Keep intact\n')
  })

  it('T7 / T10: moves deleted note to note-bin with metadata, lists it, and restores to original path or next free " 2" name', async () => {
    const { root, store } = makeVault()
    await store.createNote({ name: 'albums/Pressing notes', content: 'Keep this safe' })

    expect(await store.deleteNote('Missing.md')).toEqual({ ok: false, error: 'not-found', path: 'Missing.md' })

    const del = await store.deleteNote('albums/Pressing notes.md')
    expect(del.ok).toBe(true)
    if (!del.ok) return
    expect(del.path).toBe('albums/Pressing notes.md')

    // File is gone from notes/ and present in .yuriful/local/test-pc/note-bin/
    expect(await store.readNote('albums/Pressing notes.md')).toMatchObject({ ok: false, error: 'not-found' })
    const binDir = path.join(root, '.yuriful', 'local', 'test-pc', 'note-bin')
    expect(fs.existsSync(path.join(binDir, `${del.binId}.md`))).toBe(true)
    expect(fs.existsSync(path.join(binDir, `${del.binId}.json`))).toBe(true)

    const listed = await store.listNotes()
    expect(listed.notes).toEqual([])
    expect(listed.deleted).toHaveLength(1)
    expect(listed.deleted[0]).toMatchObject({ id: del.binId, path: 'albums/Pressing notes.md' })

    // Remove parent dir to verify restore recreates parent dirs
    fs.rmSync(path.join(root, 'notes', 'albums'), { recursive: true, force: true })

    // Restore back to original path
    const restored = await store.restoreNote(del.binId)
    expect(restored).toEqual({ ok: true, binId: del.binId, path: 'albums/Pressing notes.md' })
    expect(await store.readNote('albums/Pressing notes.md')).toMatchObject({ ok: true, content: 'Keep this safe' })
    expect((await store.listNotes()).deleted).toEqual([])

    // Restoring same binId again -> not-found
    expect(await store.restoreNote(del.binId)).toEqual({ ok: false, error: 'not-found', binId: del.binId })

    // Delete again, create a case-insensitive colliding file in its place, then restore -> gets " 2"
    const del2 = await store.deleteNote('albums/Pressing notes.md')
    expect(del2.ok).toBe(true)
    if (!del2.ok) return
    await store.createNote({ name: 'albums/pressing notes', content: 'Replacement note' })

    const restored2 = await store.restoreNote(del2.binId)
    expect(restored2).toEqual({ ok: true, binId: del2.binId, path: 'albums/Pressing notes 2.md' })
    expect(await store.readNote('albums/Pressing notes 2.md')).toMatchObject({ ok: true, content: 'Keep this safe' })
    expect(await store.readNote('albums/pressing notes.md')).toMatchObject({ ok: true, content: 'Replacement note' })
  })

  it('notifies own-write listeners on create, save, rename, delete, and restore', async () => {
    const { store } = makeVault()
    const events: Array<{ path: string; sha256: string | null | undefined }> = []
    store.onOwnWrite((relPath, rev) => events.push({ path: relPath, sha256: rev }))

    const c = await store.createNote({ name: 'Track', content: 'v1' })
    expect(c.ok).toBe(true)
    if (!c.ok) return
    await store.saveNote('Track.md', 'v2', c.revision)
    await store.renameNote('Track.md', 'Track renamed.md')
    const d = await store.deleteNote('Track renamed.md')
    expect(d.ok).toBe(true)
    if (!d.ok) return
    await store.restoreNote(d.binId)

    expect(events).toEqual([
      { path: 'Track.md', sha256: sha('v1') },
      { path: 'Track.md', sha256: sha('v2') },
      { path: 'Track.md', sha256: null },
      { path: 'Track renamed.md', sha256: sha('v2') },
      { path: 'Track renamed.md', sha256: null },
      { path: 'Track renamed.md', sha256: sha('v2') },
    ])
  })
})

describe('Spike 1 Q5 / N13: resolveVaultImagePath safety and MIME allowlist', () => {
  it('resolves valid vault-relative and note-relative image files with safe MIME types', () => {
    const { root, store } = makeVault()
    fs.mkdirSync(path.join(root, 'assets'), { recursive: true })
    fs.mkdirSync(path.join(root, 'notes', 'albums'), { recursive: true })
    const png = path.join(root, 'assets', 'cover.png')
    const jpg = path.join(root, 'assets', 'inner.jpg')
    const webp = path.join(root, 'notes', 'albums', 'sleeve.webp')
    const avif = path.join(root, 'assets', 'grain.avif')
    const gif = path.join(root, 'assets', 'loop.gif')
    for (const f of [png, jpg, webp, avif, gif]) fs.writeFileSync(f, Buffer.from([1, 2, 3]))

    expect(store.resolveVaultImagePath('Pressing notes.md', 'assets/cover.png')).toEqual({
      ok: true,
      fullPath: fs.realpathSync(png),
      mimeType: 'image/png',
    })
    expect(store.resolveVaultImagePath('Pressing notes.md', '../assets/inner.jpg')).toEqual({
      ok: true,
      fullPath: fs.realpathSync(jpg),
      mimeType: 'image/jpeg',
    })
    expect(store.resolveVaultImagePath('albums/Notes.md', 'sleeve.webp')).toEqual({
      ok: true,
      fullPath: fs.realpathSync(webp),
      mimeType: 'image/webp',
    })
    expect(store.resolveVaultImagePath(null, 'assets/grain.avif')).toEqual({
      ok: true,
      fullPath: fs.realpathSync(avif),
      mimeType: 'image/avif',
    })
    expect(store.resolveVaultImagePath('Pressing notes.md', 'assets/loop.gif')).toEqual({
      ok: true,
      fullPath: fs.realpathSync(gif),
      mimeType: 'image/gif',
    })
  })

  it('blocks ../ vault escapes, .yuriful/, external URLs, symlinks outside vault, and unsafe extensions (.svg, .html, non-images)', () => {
    const { root, outside, store } = makeVault()
    fs.mkdirSync(path.join(root, 'assets'), { recursive: true })
    fs.mkdirSync(path.join(root, 'notes'), { recursive: true })
    fs.mkdirSync(path.join(root, '.yuriful', 'previews'), { recursive: true })

    fs.writeFileSync(path.join(outside, 'secret.png'), Buffer.from([1]))
    fs.writeFileSync(path.join(root, '.yuriful', 'previews', 'frame.png'), Buffer.from([1]))
    fs.writeFileSync(path.join(root, 'assets', 'vector.svg'), '<svg></svg>')
    fs.writeFileSync(path.join(root, 'assets', 'page.html'), '<html></html>')
    fs.writeFileSync(path.join(root, 'assets', 'note.md'), '# hi')
    linkDir(outside, path.join(root, 'assets', 'escape'))

    // Escape outside vault root
    expect(store.resolveVaultImagePath(null, '../outside/secret.png')).toEqual({ ok: false, reason: 'bad-path' })
    expect(store.resolveVaultImagePath('Pressing notes.md', '../../outside/secret.png')).toEqual({ ok: false, reason: 'bad-path' })
    expect(store.resolveVaultImagePath('Pressing notes.md', '%2e%2e/%2e%2e/outside/secret.png')).toEqual({ ok: false, reason: 'bad-path' })
    expect(store.resolveVaultImagePath('Pressing notes.md', 'assets/escape/secret.png')).toEqual({ ok: false, reason: 'bad-path' })
    expect(store.resolveVaultImagePath('Pressing notes.md', 'https://example.com/pic.png')).toEqual({ ok: false, reason: 'bad-path' })
    expect(store.resolveVaultImagePath('Pressing notes.md', '/etc/passwd.png')).toEqual({ ok: false, reason: 'bad-path' })
    expect(store.resolveVaultImagePath('Pressing notes.md', 'assets\\cover.png')).toEqual({ ok: false, reason: 'bad-path' })

    // Inside .yuriful/
    expect(store.resolveVaultImagePath('Pressing notes.md', '.yuriful/previews/frame.png')).toEqual({ ok: false, reason: 'bad-path' })
    expect(store.resolveVaultImagePath('Pressing notes.md', '../.yuriful/previews/frame.png')).toEqual({ ok: false, reason: 'bad-path' })

    // Unsafe extensions (.svg, .html, .md)
    expect(store.resolveVaultImagePath('Pressing notes.md', 'assets/vector.svg')).toEqual({ ok: false, reason: 'unsupported-type' })
    expect(store.resolveVaultImagePath('Pressing notes.md', 'assets/page.html')).toEqual({ ok: false, reason: 'unsupported-type' })
    expect(store.resolveVaultImagePath('Pressing notes.md', 'assets/note.md')).toEqual({ ok: false, reason: 'unsupported-type' })

    // Missing valid image
    expect(store.resolveVaultImagePath('Pressing notes.md', 'assets/does-not-exist.png')).toEqual({ ok: false, reason: 'not-found' })
  })
})
