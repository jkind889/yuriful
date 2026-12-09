// @vitest-environment node
/// <reference types="node" />
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { NoteStore, noteRevision } from './notes.ts'
import { NoteWatcher } from './noteWatcher.ts'
import type { NoteWatchEvent } from './noteWatcher.ts'
import { removeDir, tempDir } from './testing.ts'

const dirs: string[] = []
const watchers: NoteWatcher[] = []

afterEach(() => {
  for (const w of watchers.splice(0)) w.close()
  for (const d of dirs.splice(0)) removeDir(d)
})

function makeVault(createNotesDir = true): { root: string; notesDir: string } {
  const root = tempDir('yuriful-watcher-')
  dirs.push(root)
  const notesDir = path.join(root, 'notes')
  if (createNotesDir) fs.mkdirSync(notesDir, { recursive: true })
  return { root, notesDir }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor<T>(check: () => T | undefined, timeoutMs = 2000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const val = check()
    if (val !== undefined) return val
    if (Date.now() >= deadline) throw new Error(`Timed out after ${timeoutMs}ms waiting for watcher event`)
    await sleep(15)
  }
}

describe('N14 / Spike 0 S8: NoteWatcher real filesystem events', () => {
  it('detects create, overwrite, atomic save-by-rename, delete, and rename with forward-slash paths', async () => {
    const { root, notesDir } = makeVault(true)
    const events: NoteWatchEvent[] = []
    const watcher = new NoteWatcher({
      folder: root,
      settleMs: 50,
      onEvent: (e) => events.push(e),
    })
    watchers.push(watcher)
    watcher.start()

    // 1. Create nested note
    fs.mkdirSync(path.join(notesDir, 'albums'), { recursive: true })
    const fileA = path.join(notesDir, 'albums', 'Pressing.md')
    fs.writeFileSync(fileA, 'First draft\n', 'utf8')
    const evCreate = await waitFor(() => events.find((e) => e.type === 'created' && e.path === 'albums/Pressing.md'))
    expect(evCreate).toMatchObject({
      type: 'created',
      path: 'albums/Pressing.md',
      content: 'First draft\n',
      revision: noteRevision('First draft\n'),
    })

    // 2. Overwrite (rapid multi-write bursts collapse into one changed event after 50ms quiet)
    events.length = 0
    fs.writeFileSync(fileA, 'Draft 2\n', 'utf8')
    fs.writeFileSync(fileA, 'Draft 3\n', 'utf8')
    fs.writeFileSync(fileA, 'Draft final\n', 'utf8')
    const evChange = await waitFor(() => events.find((e) => e.type === 'changed' && e.path === 'albums/Pressing.md'))
    await sleep(120)
    expect(events.filter((e) => e.type === 'changed')).toHaveLength(1)
    expect(evChange).toMatchObject({
      type: 'changed',
      path: 'albums/Pressing.md',
      content: 'Draft final\n',
      revision: noteRevision('Draft final\n'),
    })

    // 3. Atomic save-by-rename (write temp + rename over target)
    events.length = 0
    const tmp = path.join(notesDir, 'albums', '.atomic-write.tmp')
    fs.writeFileSync(tmp, 'Atomic update\n', 'utf8')
    fs.renameSync(tmp, fileA)
    const evAtomic = await waitFor(() => events.find((e) => e.type === 'changed' && e.path === 'albums/Pressing.md'))
    await sleep(120)
    expect(events).toHaveLength(1)
    expect(evAtomic).toMatchObject({
      type: 'changed',
      path: 'albums/Pressing.md',
      content: 'Atomic update\n',
      revision: noteRevision('Atomic update\n'),
    })

    // 4. Rename (delete + create with identical SHA-256 in the same settle window)
    events.length = 0
    const fileB = path.join(notesDir, 'albums', 'Renamed.md')
    fs.renameSync(fileA, fileB)
    const evRename = await waitFor(() => events.find((e) => e.type === 'renamed'))
    await sleep(120)
    expect(events).toHaveLength(1)
    expect(evRename).toMatchObject({
      type: 'renamed',
      from: 'albums/Pressing.md',
      to: 'albums/Renamed.md',
      content: 'Atomic update\n',
      revision: noteRevision('Atomic update\n'),
    })

    // 5. Delete
    events.length = 0
    fs.rmSync(fileB)
    const evDelete = await waitFor(() => events.find((e) => e.type === 'deleted' && e.path === 'albums/Renamed.md'))
    await sleep(120)
    expect(events).toEqual([{ type: 'deleted', path: 'albums/Renamed.md' }])
    expect(evDelete.type).toBe('deleted')
  })

  it('suppresses Yuriful own writes (create, save, rename, delete, restore) without dropping subsequent external edits', async () => {
    const { root, notesDir } = makeVault(true)
    const events: NoteWatchEvent[] = []
    const watcher = new NoteWatcher({
      folder: root,
      settleMs: 50,
      onEvent: (e) => events.push(e),
    })
    watchers.push(watcher)
    watcher.start()

    const store = new NoteStore({
      folder: root,
      device: 'test-pc',
      onOwnWrite: (relPath, rev) => watcher.recordOwnWrite(relPath, rev),
    })

    // Perform full NoteStore lifecycle — none should trigger external watcher events
    const created = await store.createNote({ name: 'Own', content: 'v1' })
    expect(created.ok).toBe(true)
    if (!created.ok) return
    const saved = await store.saveNote('Own.md', 'v2', created.revision)
    expect(saved.ok).toBe(true)
    const renamed = await store.renameNote('Own.md', 'Own renamed.md')
    expect(renamed.ok).toBe(true)
    const deleted = await store.deleteNote('Own renamed.md')
    expect(deleted.ok).toBe(true)
    if (!deleted.ok) return
    const restored = await store.restoreNote(deleted.binId)
    expect(restored.ok).toBe(true)

    await sleep(180)
    expect(events).toEqual([])

    // Now an external edit to the exact same file MUST still be noticed immediately
    fs.writeFileSync(path.join(notesDir, 'Own renamed.md'), 'Edited outside by Obsidian', 'utf8')
    const ext = await waitFor(() => events.find((e) => e.type === 'changed' && e.path === 'Own renamed.md'))
    expect(ext).toMatchObject({
      type: 'changed',
      path: 'Own renamed.md',
      content: 'Edited outside by Obsidian',
      revision: noteRevision('Edited outside by Obsidian'),
    })
  })

  it('watches cleanly when notes/ does not exist at startup and gets created later', async () => {
    const { root, notesDir } = makeVault(false)
    expect(fs.existsSync(notesDir)).toBe(false)

    const events: NoteWatchEvent[] = []
    const rescans: string[] = []
    const watcher = new NoteWatcher({
      folder: root,
      settleMs: 50,
      onEvent: (e) => events.push(e),
      onRescan: (reason) => rescans.push(reason),
    })
    watchers.push(watcher)
    watcher.start()

    // Startup did not fabricate an empty notes/ folder
    expect(fs.existsSync(notesDir)).toBe(false)

    // Create notes/ and a first note later
    fs.mkdirSync(notesDir, { recursive: true })
    fs.writeFileSync(path.join(notesDir, 'Late arrival.md'), 'Hello world', 'utf8')

    const created = await waitFor(() => events.find((e) => e.type === 'created' && e.path === 'Late arrival.md'))
    expect(created).toMatchObject({
      type: 'created',
      path: 'Late arrival.md',
      content: 'Hello world',
      revision: noteRevision('Hello world'),
    })
    expect(rescans).toContain('notes-created')
  })

  it('recovers exact created, changed, deleted, and renamed deltas via rescan() (overflow/error recovery)', async () => {
    const { root, notesDir } = makeVault(true)
    fs.writeFileSync(path.join(notesDir, 'keep.md'), 'same', 'utf8')
    fs.writeFileSync(path.join(notesDir, 'edit.md'), 'before', 'utf8')
    fs.writeFileSync(path.join(notesDir, 'gone.md'), 'bye', 'utf8')
    fs.writeFileSync(path.join(notesDir, 'old-name.md'), 'movable body', 'utf8')

    const events: NoteWatchEvent[] = []
    const rescans: string[] = []
    const watcher = new NoteWatcher({
      folder: root,
      settleMs: 60000, // large settle so only our explicit rescan() drives emission
      onEvent: (e) => events.push(e),
      onRescan: (r) => rescans.push(r),
    })
    watchers.push(watcher)
    watcher.start()

    // Mutate disk directly (simulating missed OS events during buffer overflow)
    fs.writeFileSync(path.join(notesDir, 'edit.md'), 'after', 'utf8')
    fs.rmSync(path.join(notesDir, 'gone.md'))
    fs.renameSync(path.join(notesDir, 'old-name.md'), path.join(notesDir, 'new-name.md'))
    fs.writeFileSync(path.join(notesDir, 'added.md'), 'fresh', 'utf8')

    await watcher.rescan('overflow')

    expect(rescans).toEqual(['overflow'])
    expect(events).toHaveLength(4)
    expect(events).toContainEqual(expect.objectContaining({ type: 'changed', path: 'edit.md', content: 'after' }))
    expect(events).toContainEqual({ type: 'deleted', path: 'gone.md' })
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'renamed', from: 'old-name.md', to: 'new-name.md', content: 'movable body' }),
    )
    expect(events).toContainEqual(expect.objectContaining({ type: 'created', path: 'added.md', content: 'fresh' }))
  })

  it('ignores hidden files, temp files, and non-.md files, and stops cleanly on close()', async () => {
    const { root, notesDir } = makeVault(true)
    const events: NoteWatchEvent[] = []
    const watcher = new NoteWatcher({
      folder: root,
      settleMs: 50,
      onEvent: (e) => events.push(e),
    })
    watchers.push(watcher)
    watcher.start()

    fs.writeFileSync(path.join(notesDir, '.yuriful-tmp-dev-abcdef123456.tmp'), 'tmp', 'utf8')
    fs.writeFileSync(path.join(notesDir, '.hidden.md'), 'hidden', 'utf8')
    fs.writeFileSync(path.join(notesDir, 'photo.png'), Buffer.from([1, 2, 3]))
    await sleep(140)
    expect(events).toEqual([])

    // After close(), further writes emit nothing and no timers remain
    watcher.close()
    fs.writeFileSync(path.join(notesDir, 'after-close.md'), 'should not emit', 'utf8')
    await sleep(140)
    expect(events).toEqual([])
  })

  it('ignores identical-byte rewrites and detects external case-only renames on Windows', async () => {
    const { root, notesDir } = makeVault(true)
    const file = path.join(notesDir, 'TitleCase.md')
    fs.writeFileSync(file, 'Stable content\n', 'utf8')

    const events: NoteWatchEvent[] = []
    const watcher = new NoteWatcher({
      folder: root,
      settleMs: 50,
      onEvent: (e) => events.push(e),
    })
    watchers.push(watcher)
    watcher.start()

    // Rewriting identical bytes should NOT emit a changed event
    fs.writeFileSync(file, 'Stable content\n', 'utf8')
    await sleep(140)
    expect(events).toEqual([])

    // External case-only rename emits renamed
    fs.renameSync(file, path.join(notesDir, 'titlecase.md'))
    const ev = await waitFor(() => events.find((e) => e.type === 'renamed'))
    await sleep(120)
    expect(events).toHaveLength(1)
    expect(ev).toMatchObject({
      type: 'renamed',
      from: 'TitleCase.md',
      to: 'titlecase.md',
      content: 'Stable content\n',
      revision: noteRevision('Stable content\n'),
    })
  })
})
