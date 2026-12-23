/**
 * The rules of `noteSync.ts` (S1 to S9; Slice 5 plan N16 to N20, spec rules 64 to 69, T3, T6, T7, T9),
 * against a fake host (the canvas's note cards and one history step) and a fake note API that holds
 * files in memory as the server does (revisions, 409 on a stale save, a bin).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { noteDocToBlocks, readNoteMarkdown } from '../model/notes/index.ts'
import { FONT_IDS } from '../model/richText.ts'
import type { BlockNode, FontId, TextRecord } from '../model/types.ts'
import type { NoteApi } from '../persistence/noteApi.ts'
import { textRevision } from '../persistence/sha256.ts'
import type { NoteReadAnswer } from '../persistence/vaultApi.ts'
import { NoteSync, blocksOfText, contentOfBlocks, lineDiff, markdownOfBlocks, noteNameRefusal, noteRefusalSentence, withBlocks } from './noteSync.ts'
import type { NoteCard, NoteChangeReason, NoteSyncHost } from './noteSync.ts'
import { blocksOfDoc, docFromBlocks } from './textSchema.ts'

const RICH = [
  '---',
  'tags: [sleeve]',
  '---',
  '',
  '# Pressing notes',
  '',
  'Test pressing due  ',
  '14 March',
  '',
  '#### Kept as it is',
  '',
  '| Side | Tracks |',
  '|------|--------|',
  '| A    | 5      |',
  '',
  '<!-- ask the plant -->',
  '',
  '- [x] Order test pressing',
  '- [ ] Approve proof',
  '',
  '> Warm grain',
  '',
  '```js',
  'const x = 1',
  '```',
  '',
  'Last line',
  '',
].join('\n')

class FakeFiles {
  /** A revision is made from the words, as the server's is: the same words again have the same one. */
  files = new Map<string, { content: string; rev: string }>()
  bin = new Map<string, { path: string; content: string }>()
  calls: Array<{ op: string; args: unknown[] }> = []
  private seq = 0
  put(path: string, content: string) {
    this.files.set(path, { content, rev: textRevision(content) })
  }
  rev(path: string) {
    return this.files.get(path)?.rev ?? ''
  }
  /** Other boards that still show a note (T7). */
  elsewhere = new Set<string>()
  /** Files another program holds open: they cannot go to the bin. */
  held = new Set<string>()
  /** While set, every save waits for it before answering. */
  hold: Promise<void> | null = null
  /** While set, every read is answered only then, with what the file held when it was asked for. */
  holdRead: Promise<void> | null = null
  api: NoteApi = {
    list: async () => ({ ok: true, notes: [...this.files].map(([path, f]) => ({ path, firstLine: f.content.split('\n')[0]!, modifiedAt: 0, size: f.content.length })), deleted: [] }),
    read: async (path) => {
      this.calls.push({ op: 'read', args: [path] })
      const f = this.files.get(path)
      const answer: NoteReadAnswer = f ? { ok: true, path, content: f.content, revision: f.rev, size: f.content.length, modifiedAt: 0 } : { ok: false, error: 'not-found', path }
      if (this.holdRead) await this.holdRead
      return answer
    },
    create: async (name, content, unique) => {
      this.calls.push({ op: 'create', args: [name, content, unique] })
      let path = `${name}.md`
      for (let n = 2; unique && this.files.has(path); n++) path = `${name} ${n}.md`
      if (this.files.has(path)) return { ok: false, error: 'exists', path }
      this.put(path, content)
      return { ok: true, path, revision: this.rev(path), modifiedAt: 0, size: content.length }
    },
    save: async (path, content, baseRevision) => {
      this.calls.push({ op: 'save', args: [path, content, baseRevision] })
      // A save the test holds in flight answers once it is let go, from the files as they are then.
      if (this.hold) await this.hold
      const f = this.files.get(path)
      if (!f) return { ok: false, error: 'not-found', path }
      if (f.rev !== baseRevision) return { ok: false, error: 'conflict', path, content: f.content, revision: f.rev }
      this.put(path, content)
      return { ok: true, path, revision: this.rev(path), modifiedAt: 0, size: content.length }
    },
    rename: async () => ({ ok: false, error: 'busy' }),
    remove: async (path, opts) => {
      this.calls.push({ op: 'remove', args: [path, opts] })
      if (this.held.has(path)) return { ok: false, error: 'busy', path }
      if (opts?.onlyIfUnreferenced && this.elsewhere.has(path)) return { ok: true, binned: false, path }
      const f = this.files.get(path)
      if (!f) return { ok: false, error: 'not-found', path }
      const binId = `bin-${++this.seq}`
      this.bin.set(binId, { path, content: f.content })
      this.files.delete(path)
      return { ok: true, binned: true, binId, path }
    },
    restore: async (binId) => {
      this.calls.push({ op: 'restore', args: [binId] })
      const b = this.bin.get(binId)
      if (!b) return { ok: false, error: 'not-found' }
      this.bin.delete(binId)
      this.put(b.path, b.content)
      return { ok: true, path: b.path, binId, revision: this.rev(b.path) }
    },
  }
  ops(op: string) {
    return this.calls.filter((c) => c.op === op)
  }
}

const para = (text: string): BlockNode => ({ type: 'paragraph', content: [{ text }] })

class FakeHost implements NoteSyncHost {
  cardsNow: NoteCard[] = []
  history: TextRecord[] = []
  merged: Array<{ id: string; marked: readonly string[] }> = []
  notices: Array<{ kind: string; message: string; undo?: boolean }> = []
  ended: string[] = []
  repointed: Array<{ from: string; to: string; ids?: readonly string[] }> = []
  isEditable = true
  constructor(readonly api: NoteApi) {}
  boardFile = () => 'Moodboard.board.jsonl'
  editable = () => this.isEditable
  cards = () => this.cardsNow.map((c) => ({ ...c, blocks: c.blocks }))
  showBlocks = (id: string, blocks: BlockNode[]) => {
    const c = this.cardsNow.find((x) => x.id === id)
    if (c) c.blocks = blocks
  }
  mergeIntoEdit = (id: string, blocks: BlockNode[], marked: readonly string[]) => {
    this.merged.push({ id, marked })
    this.showBlocks(id, blocks)
  }
  mapHistory = (pick: (rec: TextRecord) => boolean, fn: (rec: TextRecord) => TextRecord) => {
    this.history = this.history.map((r) => (pick(r) ? fn(r) : r))
  }
  /** The board's cards as stored by its last save asked for with `persist` (rule 69's last known words). */
  stored: NoteCard[] | null = null
  persist = () => {
    this.stored = this.cardsNow.map((c) => ({ ...c }))
  }
  repoint = (from: string, to: string, ids?: readonly string[]) => {
    this.repointed.push({ from, to, ...(ids && { ids }) })
    for (const c of this.cardsNow) if (c.noteFile === from && (!ids || ids.includes(c.id))) c.noteFile = to
  }
  endEdit = (id: string) => {
    this.ended.push(id)
    const c = this.cardsNow.find((x) => x.id === id)
    if (c) c.editing = false
  }
  notify = (kind: 'info' | 'error', message: string, undo?: boolean) => {
    this.notices.push({ kind, message, ...(undo && { undo }) })
  }
  changed = () => {}
  now = () => 1_700_000_000_000
}

const rec = (id: string, noteFile: string, blocks: BlockNode[]): TextRecord => withBlocks({ id, type: 'text', text: '', fontSize: 20, width: 300, left: 0, top: 0, angle: 0, noteFile }, blocks)

let files: FakeFiles
let host: FakeHost
let sync: NoteSync

async function settle() {
  for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(600)
}

function cardOf(id: string, noteFile: string, blocks: BlockNode[] = [para('cached words')]): NoteCard {
  const c: NoteCard = { id, noteFile, blocks, editing: false }
  host.cardsNow.push(c)
  host.history.push(rec(id, noteFile, blocks))
  return c
}

const changeCards = (reason: NoteChangeReason = 'edit') => sync.cardsChanged(reason)

beforeEach(() => {
  vi.useFakeTimers()
  files = new FakeFiles()
  host = new FakeHost(files.api)
  sync = new NoteSync(host)
})
afterEach(() => {
  sync.dispose()
  vi.useRealTimers()
})

describe('S1: a board that opens reads its notes', () => {
  it('keeps saved note edits and their history through live board changes, without binning removed notes', async () => {
    files.put('N.md', 'One\n')
    files.put('Removed.md', 'Keep me\n')
    files.put('Added.md', 'Added\n')
    const card = cardOf('a', 'N.md')
    cardOf('b', 'Removed.md')
    sync.opened()
    await settle()
    card.blocks = [para('Two')]
    expect(sync.hasLocalChanges()).toBe(true)
    await sync.flush()
    expect(sync.hasLocalChanges()).toBe(false)
    const incoming = sync.currentWords(rec('a', 'N.md', [para('Old cache')]))
    expect(incoming.text).toBe('Two')
    expect(host.history[0]?.text).toBe('One')
    host.cardsNow = [{ ...card, blocks: blocksOfText(incoming) }]
    const added = cardOf('c', 'Added.md')
    sync.opened()
    await settle()
    expect(added.blocks).toEqual([para('Added')])
    expect(files.ops('remove')).toEqual([])
    expect(files.ops('save')).toHaveLength(1)
  })

  it('shows the file’s words on its card, in history too, and saves nothing back (rule 66)', async () => {
    files.put('Pressing notes.md', RICH)
    const a = cardOf('a', 'Pressing notes.md')
    sync.opened()
    await settle()
    const expected = noteDocToBlocks(readNoteMarkdown(RICH))
    expect(a.blocks).toEqual(expected)
    expect(blocksOfText(host.history[0]!)).toEqual(blocksOfText(withBlocks(host.history[0]!, expected)))
    expect(markdownOfBlocks(blocksOfText(host.history[0]!), undefined, readNoteMarkdown(RICH))).toBe(RICH)
    expect(files.ops('read')).toHaveLength(1)
    expect(files.ops('save')).toEqual([])
  })

  it('a card whose file is not there is missing (rule 69): its words stay, it is read-only, and nothing is written', async () => {
    const a = cardOf('a', 'Gone.md', [para('last known words')])
    sync.opened()
    await settle()
    expect(a.blocks).toEqual([para('last known words')])
    expect(sync.readOnly(a)).toBe(true)
    expect(sync.badge('Gone.md')).toBe('missing')
    a.blocks = [para('typed anyway')]
    changeCards()
    await settle()
    expect(files.ops('save')).toEqual([])
  })
})

describe('S2: typing saves only what changed', () => {
  it('an edited line is written over the file as read; front matter, H4, table, comment and fences stay byte for byte', async () => {
    files.put('Pressing notes.md', RICH)
    const a = cardOf('a', 'Pressing notes.md')
    sync.opened()
    await settle()
    a.editing = true
    a.blocks = a.blocks.map((blk) => (blk.type === 'paragraph' && JSON.stringify(blk).includes('Last line') ? para('Last line, edited') : blk))
    const typed = a.blocks
    changeCards()
    await vi.advanceTimersByTimeAsync(100)
    expect(files.ops('save')).toEqual([]) // half a second after the last change
    await settle()
    const saved = files.files.get('Pressing notes.md')!.content
    expect(saved).toBe(RICH.replace('Last line', 'Last line, edited'))
    expect(files.ops('save')).toHaveLength(1)
    // The answer to the save changes no card, and nothing more is saved.
    expect(a.blocks).toBe(typed)
    await settle()
    expect(files.ops('save')).toHaveLength(1)
  })

  it('flush saves at once', async () => {
    files.put('N.md', 'One\n')
    const a = cardOf('a', 'N.md')
    sync.opened()
    await settle()
    a.blocks = [para('Two')]
    changeCards()
    await sync.flush()
    expect(files.files.get('N.md')!.content).toBe('Two\n')
  })
})

describe('what still has to reach a file (rule D3 of the phone view)', () => {
  /** What `saving` was each time the host was told of a change. */
  const watch = () => {
    const seen: boolean[] = []
    host.changed = () => seen.push(sync.saving)
    return seen
  }

  it('counts from the change until the file holds it, and says so both times', async () => {
    files.put('N.md', 'One\n')
    const card = cardOf('a', 'N.md')
    sync.opened()
    await settle()
    const seen = watch()
    card.blocks = [para('Two')]
    changeCards()
    await vi.advanceTimersByTimeAsync(10)
    expect([seen, sync.saving]).toEqual([[true], true])
    await settle()
    expect(files.files.get('N.md')!.content).toBe('Two\n')
    expect([seen.at(-1), sync.saving]).toEqual([false, false])
  })

  it('stops counting when the change is taken back, or its card goes, before it was written', async () => {
    files.put('N.md', 'One\n')
    const card = cardOf('a', 'N.md')
    sync.opened()
    await settle()
    card.blocks = [para('Two')]
    changeCards()
    await vi.advanceTimersByTimeAsync(10)
    card.blocks = [para('One')]
    await settle()
    expect(sync.saving).toBe(false)
    card.blocks = [para('Two')]
    changeCards()
    await vi.advanceTimersByTimeAsync(10)
    host.cardsNow = []
    changeCards('delete')
    expect(sync.saving).toBe(false)
  })

  it('stops counting a note whose file can’t be written after ten seconds, keeps its words and still writes them later', async () => {
    files.put('N.md', 'One\n')
    const card = cardOf('a', 'N.md')
    sync.opened()
    await settle()
    const save = files.api.save
    files.api.save = async () => ({ ok: false, error: 'busy', path: 'N.md' })
    const seen = watch()
    card.blocks = [para('Two')]
    changeCards()
    await vi.advanceTimersByTimeAsync(7000)
    expect([sync.saving, sync.hasLocalChanges(), sync.unwritten]).toEqual([true, true, true])
    await vi.advanceTimersByTimeAsync(4000)
    expect([seen.at(-1), sync.saving, sync.hasLocalChanges()]).toEqual([false, false, false])
    expect(sync.unwritten).toBe(true) // leaving still asks
    // A newer board taken now keeps the words on the card.
    expect(sync.currentWords(rec('a', 'N.md', [para('One')])).text).toBe('Two')
    expect(host.notices).toHaveLength(1)
    files.api.save = save
    await settle()
    expect(files.files.get('N.md')!.content).toBe('Two\n')
    expect(sync.unwritten).toBe(false)
  })

  it('has words to lose after failures until an Undo has settled, and again once new ones are typed; none for a missing note', async () => {
    files.put('N.md', 'One\n')
    const card = cardOf('a', 'N.md')
    sync.opened()
    await settle()
    expect(sync.unwritten).toBe(false)
    files.api.save = async () => ({ ok: false, error: 'busy', path: 'N.md' })
    const show = async (words: string) => {
      card.blocks = [para(words)]
      changeCards()
      await vi.advanceTimersByTimeAsync(10)
    }
    await show('Two')
    await vi.advanceTimersByTimeAsync(11_000)
    await show('One')
    await settle()
    expect(sync.unwritten).toBe(false)
    await show('Three')
    expect([sync.unwritten, sync.saving]).toEqual([true, false])
    files.files.delete('N.md')
    sync.heard({ type: 'note-deleted', path: 'N.md' })
    expect(sync.unwritten).toBe(false)
  })

  it('counts a copy until its file is made, or could not be', async () => {
    files.put('N.md', 'One\n')
    const a = cardOf('a', 'N.md')
    sync.opened()
    await settle()
    cardOf('copy', 'N.md', a.blocks)
    files.api.create = async () => ({ ok: false, error: 'busy', path: 'N.md' })
    const seen = watch()
    const made = sync.fork(['copy'])
    expect(sync.unwritten).toBe(true)
    await made
    expect(seen[0]).toBe(true)
    expect([seen.at(-1), sync.saving, sync.hasLocalChanges(), sync.unwritten]).toEqual([false, false, false, false])
  })
})

describe('S3, S5: outside changes merge with local ones (T3)', () => {
  it('a stale save is merged line by line with the file and saved over it', async () => {
    files.put('N.md', 'One\nTwo\nThree\n')
    const a = cardOf('a', 'N.md')
    sync.opened()
    await settle()
    files.put('N.md', 'One\nTwo\nThree\nFour\n') // outside, unheard yet
    a.blocks = noteDocToBlocks(readNoteMarkdown('One\nTwo, typed\nThree\n'))
    changeCards()
    await settle()
    expect(files.files.get('N.md')!.content).toBe('One\nTwo, typed\nThree\nFour\n')
  })

  it('while a card is edited, an outside change merges into the edit, marks a same-line clash, and saves the merge', async () => {
    files.put('N.md', 'One\n\nTwo\n')
    const a = cardOf('a', 'N.md')
    sync.opened()
    await settle()
    a.editing = true
    a.blocks = noteDocToBlocks(readNoteMarkdown('One mine\n\nTwo\n'))
    files.put('N.md', 'One theirs\n\nTwo\n')
    sync.heard({ type: 'note-changed', path: 'N.md', revision: files.rev('N.md'), content: 'One theirs\n\nTwo\n', mtimeMs: 0 })
    await settle()
    expect(host.merged.length).toBeGreaterThan(0)
    expect(host.merged.at(-1)!.marked).toEqual(['One theirs'])
    expect(sync.marked('N.md')).toEqual(['One theirs'])
    const saved = files.files.get('N.md')!.content
    expect(saved).toContain('One mine')
    expect(saved).toContain('One theirs')
    expect(saved).toContain('Two')
    // History takes the outside words, so a later Undo cannot write them away.
    expect(blocksOfText(host.history[0]!)).toEqual(blocksOfText(rec('x', 'N.md', noteDocToBlocks(readNoteMarkdown('One theirs\n\nTwo\n')))))
    sync.editEnded('N.md')
    expect(sync.marked('N.md')).toEqual([])
  })
})

describe('S4: outside changes while not editing (rule 67)', () => {
  it('cards show the new words at once, marked changed outside with the time and the words before', async () => {
    files.put('N.md', 'Before\n')
    const a = cardOf('a', 'N.md')
    sync.opened()
    await settle()
    files.put('N.md', 'After\n')
    sync.heard({ type: 'note-changed', path: 'N.md', revision: files.rev('N.md'), content: 'After\n', mtimeMs: 0 })
    await settle()
    expect(a.blocks).toEqual([para('After')])
    expect(sync.badge('N.md')).toBe('outside')
    expect(sync.info(a).outside).toEqual({ before: 'Before\n', after: 'After\n', at: host.now() })
    expect(sync.outsideBefore('N.md')).toBe('Before\n')
    expect(blocksOfText(host.history[0]!)).toEqual([para('After')])
    expect(files.ops('save')).toEqual([])
    sync.dismissOutside('N.md')
    expect(sync.badge('N.md')).toBeNull()
  })

  it('an echo of the tab’s own revision changes nothing', async () => {
    files.put('N.md', 'Same\n')
    const a = cardOf('a', 'N.md')
    sync.opened()
    await settle()
    sync.heard({ type: 'note-changed', path: 'N.md', revision: files.rev('N.md'), content: 'Same\n', mtimeMs: 0 })
    await settle()
    expect(sync.badge('N.md')).toBeNull()
    expect(a.blocks).toEqual([para('Same')])
  })
})

/**
 * The live link comes back and the notes are read again while the person goes on typing. "Meanwhile" is
 * what happened to the file while the link was broken: this tab was not told of it.
 */
describe('a note read again when the live link is back never holds back or undoes a save of it', () => {
  const TYPED = 'One, typed\nTwo\n'
  let card: NoteCard
  let answerRead: () => void
  let answerSave: () => void
  let looked: Promise<boolean>

  const words = () => files.files.get('N.md')?.content
  const shown = () => `${markdownOfBlocks(card.blocks, undefined)}\n`
  const holdReads = () => (files.holdRead = new Promise<void>((done) => (answerRead = () => ((files.holdRead = null), done()))))
  const holdSaves = () => (files.hold = new Promise<void>((done) => (answerSave = () => ((files.hold = null), done()))))
  /** A moment, for what follows from an answer, but too short for a change to be saved. */
  const moment = () => vi.advanceTimersByTimeAsync(10)
  const type = async (text: string) => {
    card.blocks = noteDocToBlocks(readNoteMarkdown(text))
    changeCards()
    await moment()
  }
  const reread = async () => {
    looked = sync.reread()
    await moment()
  }

  beforeEach(async () => {
    files.put('N.md', 'One\nTwo\n')
    card = cardOf('a', 'N.md')
    sync.opened()
    await settle()
    files.calls = []
    holdReads()
  })

  type Step = 'typed' | 'save sent' | 'save answered' | 'read answered'
  const ORDERS: Step[][] = [
    ['read answered'],
    ['read answered', 'typed', 'save sent', 'save answered'],
    ['typed', 'read answered', 'save sent', 'save answered'],
    ['typed', 'save sent', 'read answered', 'save answered'],
    ['typed', 'save sent', 'save answered', 'read answered'],
  ]
  const STEPS: Record<Step, () => Promise<unknown>> = {
    typed: () => type(shown().replace('One', 'One, typed')),
    'save sent': async () => {
      holdSaves()
      await vi.advanceTimersByTimeAsync(600)
    },
    'save answered': async () => {
      answerSave()
      await moment()
    },
    'read answered': async () => {
      answerRead()
      await moment()
    },
  }
  const go = async (order: Step[]) => {
    await reread()
    for (const step of order) await STEPS[step]()
    await settle()
    expect(await looked).toBe(true)
    expect(sync.saving).toBe(false)
  }

  describe.each(ORDERS.map((order) => ({ name: order.join(', '), order, typing: order.length > 1 })))('$name', ({ order, typing }) => {
    it('the file unchanged: it holds what was typed, and nothing is shown as changed outside', async () => {
      await go(order)
      const expected = typing ? TYPED : 'One\nTwo\n'
      expect([words(), shown(), sync.badge('N.md')]).toEqual([expected, expected, null])
      expect(files.ops('save')).toHaveLength(typing ? 1 : 0)
    })

    it('changed outside meanwhile: the newer words are taken, merged with what was typed', async () => {
      files.put('N.md', 'One\nTwo\nThree\n')
      await go(order)
      const expected = typing ? 'One, typed\nTwo\nThree\n' : 'One\nTwo\nThree\n'
      expect([words(), shown()]).toEqual([expected, expected])
      // Taken with nothing typed yet, it is a change outside to look at (rule 67). A merge is not.
      expect(sync.badge('N.md')).toBe(order[0] === 'read answered' ? 'outside' : null)
    })

    it('deleted meanwhile: the card is missing with its words as they are, and no file is made', async () => {
      files.files.delete('N.md')
      if (order[0] === 'read answered') order = ['read answered'] // the card can't be typed into from here
      await go(order)
      expect([words(), shown(), sync.badge('N.md')]).toEqual([undefined, order.length > 1 ? TYPED : 'One\nTwo\n', 'missing'])
    })
  })

  it('writes the words before the read is answered, and counts the note as looked at once it is', async () => {
    await reread()
    await type(TYPED)
    await settle()
    expect([words(), sync.saving]).toEqual([TYPED, false])
    let known: boolean | null = null
    void looked.then((k) => (known = k))
    await moment()
    expect(known).toBeNull()
    answerRead()
    await moment()
    expect(known).toBe(true)
    expect([words(), shown(), sync.badge('N.md')]).toEqual([TYPED, TYPED, null])
  })

  it('merges into a card still being edited', async () => {
    files.put('N.md', 'One\nTwo\nThree\n')
    await reread()
    card.editing = true
    await type(TYPED)
    answerRead()
    await settle()
    expect(host.merged).toHaveLength(1)
    expect([words(), shown()]).toEqual(['One, typed\nTwo\nThree\n', 'One, typed\nTwo\nThree\n'])
  })

  it('drops an answer with words this tab wrote and took back meanwhile', async () => {
    let arrive = () => {}
    const read = files.api.read
    files.api.read = async (path) => {
      await new Promise<void>((done) => (arrive = done))
      return read(path)
    }
    await reread()
    await type(TYPED)
    await settle()
    arrive() // it finds the typed words
    await moment()
    await type('One\nTwo\n') // the words, and so the revision, the tab knew when it asked
    await settle()
    answerRead()
    await settle()
    expect(await looked).toBe(true)
    expect([words(), shown(), sync.badge('N.md')]).toEqual(['One\nTwo\n', 'One\nTwo\n', null])
  })

  it('drops an answer older than a change it was told of', async () => {
    files.put('N.md', 'Older\n')
    await reread()
    files.put('N.md', 'Newest\n')
    sync.heard({ type: 'note-changed', path: 'N.md', revision: files.rev('N.md'), content: 'Newest\n', mtimeMs: 0 })
    await moment()
    answerRead()
    await settle()
    expect(await looked).toBe(true)
    expect(shown()).toBe('Newest\n')
    expect(sync.info(card).outside).toMatchObject({ before: 'One\nTwo\n', after: 'Newest\n' })
  })

  it('drops an answer from before a deletion, or a return with the same words, that it was told of', async () => {
    await reread()
    files.files.delete('N.md')
    sync.heard({ type: 'note-deleted', path: 'N.md' })
    answerRead()
    await settle()
    expect([await looked, sync.badge('N.md')]).toEqual([true, 'missing'])

    holdReads()
    await reread() // finds no file
    files.put('N.md', 'One\nTwo\n')
    sync.heard({ type: 'note-changed', path: 'N.md', revision: files.rev('N.md'), content: 'One\nTwo\n', mtimeMs: 0 })
    await moment()
    answerRead()
    await settle()
    expect([await looked, sync.badge('N.md'), shown()]).toEqual([true, null, 'One\nTwo\n'])
  })

  it('drops an answer from before a message that only confirms what it knows: the same words, or the same absence', async () => {
    const back = { type: 'note-changed', path: 'N.md', revision: files.rev('N.md'), content: 'One\nTwo\n', mtimeMs: 0 } as const
    files.files.delete('N.md')
    await reread() // finds no file
    files.put('N.md', 'One\nTwo\n')
    sync.heard(back)
    await type(TYPED)
    answerRead()
    await settle()
    expect([await looked, sync.badge('N.md'), shown(), words()]).toEqual([true, null, TYPED, TYPED])

    files.files.delete('N.md')
    sync.heard({ type: 'note-deleted', path: 'N.md' })
    files.put('N.md', 'Other\n')
    holdReads()
    await reread() // finds other words
    files.files.delete('N.md')
    sync.heard({ type: 'note-deleted', path: 'N.md' })
    answerRead()
    await settle()
    expect([await looked, sync.badge('N.md'), shown()]).toEqual([true, 'missing', TYPED])
  })

  it.each(['first', 'last'])('uses only the newest of two looks, its answer coming %s', async (order) => {
    files.put('N.md', 'Older\n')
    await reread()
    const older = answerRead
    files.put('N.md', 'Newest\n')
    holdReads()
    await reread()
    const answers = order === 'first' ? [answerRead, older] : [older, answerRead]
    for (const answer of answers) {
      answer()
      await moment()
      expect(shown()).not.toBe('Older\n')
    }
    expect([await looked, shown()]).toEqual([true, 'Newest\n'])
    expect(sync.info(card).outside).toMatchObject({ before: 'One\nTwo\n' })
  })

  it('looks again when the newest of two looks failed, and does not use the older answer instead', async () => {
    files.put('N.md', 'Older\n')
    await reread()
    const read = files.api.read
    files.api.read = async () => ({ ok: false, error: 'busy', path: 'N.md' })
    expect(await sync.reread()).toBe(false)
    answerRead()
    await settle()
    expect(shown()).toBe('One\nTwo\n')
    files.api.read = read
    expect(await sync.reread()).toBe(true)
    expect(shown()).toBe('Older\n')
  })

  it('drops an answer that found no file because this tab had just put it in the bin, and Undo brings it back', async () => {
    let answerRemove = () => {}
    const remove = files.api.remove
    files.api.remove = async (...args) => {
      const answer = await remove(...args)
      await new Promise<void>((done) => (answerRemove = done))
      return answer
    }
    files.holdRead = null
    host.cardsNow = []
    let asked = () => {}
    const read = files.api.read
    files.api.read = async (path) => {
      await new Promise<void>((done) => (asked = done))
      return read(path)
    }
    await reread()
    changeCards('delete')
    await moment()
    asked() // the read reaches the folder after the delete did
    await moment()
    answerRemove()
    await moment()
    files.api.read = read
    expect(host.stored).toBeNull()
    expect(sync.badge('N.md')).toBeNull()
    host.cardsNow = [card]
    changeCards('history')
    await settle()
    expect([await looked, words(), sync.badge('N.md')]).toEqual([true, 'One\nTwo\n', null])
  })

  it('takes a change made after a save whose answer was still on its way when the link came back', async () => {
    holdSaves()
    files.api.save = async (path, content) => {
      files.put(path, content) // in the folder at once; only the answer is slow
      const revision = files.rev(path)
      await files.hold
      return { ok: true, path, revision, modifiedAt: 0, size: content.length }
    }
    files.holdRead = null
    await type(TYPED)
    await vi.advanceTimersByTimeAsync(600)
    files.put('N.md', 'One, typed\nTwo\nThree\n')
    await reread()
    answerSave()
    await settle()
    expect(await looked).toBe(true)
    expect(shown()).toBe('One, typed\nTwo\nThree\n')
  })

  it('has not looked at a note that could not be read', async () => {
    files.api.read = async () => ({ ok: false, error: 'busy', path: 'N.md' })
    expect(await sync.reread()).toBe(false)
    files.api.read = () => Promise.reject(new Error('unreachable'))
    expect(await sync.reread()).toBe(false)
    expect(sync.badge('N.md')).toBeNull()
  })
})

describe('S6: deleted or renamed outside', () => {
  it('a note deleted outside leaves its cards missing; an edited one leaves its edit', async () => {
    files.put('N.md', 'Words\n')
    const a = cardOf('a', 'N.md')
    sync.opened()
    await settle()
    a.editing = true
    sync.heard({ type: 'note-deleted', path: 'N.md' })
    expect(sync.badge('N.md')).toBe('missing')
    expect(host.ended).toEqual(['a'])
    expect(a.blocks).toEqual([para('Words')])
  })

  it('renamed outside (no updatedBoards) is missing; renamed in a tab is handed to the editor', async () => {
    files.put('N.md', 'Words\n')
    cardOf('a', 'N.md')
    sync.opened()
    await settle()
    expect(sync.heard({ type: 'note-renamed', from: 'N.md', to: 'M.md', updatedBoards: ['Moodboard.board.jsonl'] })).toEqual({ renamed: { from: 'N.md', to: 'M.md', updatedBoards: ['Moodboard.board.jsonl'] } })
    expect(sync.badge('N.md')).toBeNull()
    sync.heard({ type: 'note-renamed', from: 'N.md', to: 'M.md' })
    expect(sync.badge('N.md')).toBe('missing')
  })
})

describe('S7, S8: the last card of a note (T7)', () => {
  it('a delete bins the file with a line offering Undo; the card coming back brings the file back', async () => {
    files.put('Pressing notes.md', 'Words\n')
    const a = cardOf('a', 'Pressing notes.md')
    sync.opened()
    await settle()
    host.cardsNow = []
    changeCards('delete')
    await settle()
    expect(files.ops('remove')[0]!.args).toEqual(['Pressing notes.md', { onlyIfUnreferenced: true, ignoreBoard: 'Moodboard.board.jsonl' }])
    expect(files.files.has('Pressing notes.md')).toBe(false)
    expect(host.notices).toEqual([{ kind: 'info', message: 'Pressing notes.md moved to the bin', undo: true }])
    host.cardsNow = [a]
    changeCards('history')
    await settle()
    expect(files.files.get('Pressing notes.md')!.content).toBe('Words\n')
    expect(sync.badge('Pressing notes.md')).toBeNull()
    // Redo bins it again, quietly.
    host.cardsNow = []
    changeCards('history')
    await settle()
    expect(files.files.has('Pressing notes.md')).toBe(false)
    expect(host.notices).toHaveLength(1)
  })

  it('a card that is not the last of its note (another board) leaves the file', async () => {
    files.put('N.md', 'Words\n')
    files.elsewhere.add('N.md')
    cardOf('a', 'N.md')
    sync.opened()
    await settle()
    host.cardsNow = []
    changeCards('delete')
    await settle()
    expect(files.files.has('N.md')).toBe(true)
    expect(host.notices).toEqual([])
  })

  it('undoing the placing of a note the tab did not make leaves the file in notes/', async () => {
    files.put('From Obsidian.md', 'Words\n')
    cardOf('a', 'From Obsidian.md')
    sync.opened()
    await settle()
    host.cardsNow = []
    changeCards('history')
    await settle()
    expect(files.ops('remove')).toEqual([])
  })

  it('a quick Undo straight after the delete keeps the file where it is', async () => {
    files.put('N.md', 'Words\n')
    const a = cardOf('a', 'N.md')
    sync.opened()
    await settle()
    host.cardsNow = []
    changeCards('delete')
    host.cardsNow = [a]
    changeCards('history')
    await settle()
    expect(files.files.has('N.md')).toBe(true)
  })
})

describe('S9: copies get files of their own (T6)', () => {
  it('a duplicated card gets `<name> 2.md` with the note’s words, and is read-only until it has', async () => {
    files.put('Pressing notes.md', RICH)
    const a = cardOf('a', 'Pressing notes.md')
    sync.opened()
    await settle()
    const copy = cardOf('copy', 'Pressing notes.md', a.blocks)
    const forked = sync.fork(['copy'])
    expect(sync.readOnly(copy)).toBe(true)
    await forked
    await settle()
    expect(copy.noteFile).toBe('Pressing notes 2.md')
    expect(files.files.get('Pressing notes 2.md')!.content).toBe(RICH)
    expect(sync.readOnly(copy)).toBe(false)
    expect(files.ops('save')).toEqual([])
    // Changing the copy leaves the first as it was.
    copy.blocks = copy.blocks.map((blk) => (blk.type === 'paragraph' && JSON.stringify(blk).includes('Last line') ? para('Copy only') : blk))
    changeCards()
    await settle()
    expect(files.files.get('Pressing notes.md')!.content).toBe(RICH)
    expect(files.files.get('Pressing notes 2.md')!.content).toContain('Copy only')
    // Undo of the duplicate bins the copy's file quietly (the tab made it).
    host.cardsNow = host.cardsNow.filter((c) => c.id !== 'copy')
    changeCards('history')
    await settle()
    expect(files.files.has('Pressing notes 2.md')).toBe(false)
    expect(host.notices).toEqual([])
  })

  it('N4: a copy whose file could not be made stays waiting: read-only, never saved to the first card’s file, and not its card', async () => {
    files.put('Pressing notes.md', 'Matte sleeve\n')
    const a = cardOf('a', 'Pressing notes.md')
    sync.opened()
    await settle()
    const copy = cardOf('copy', 'Pressing notes.md', a.blocks)
    files.api.create = async () => ({ ok: false, error: 'busy', path: 'Pressing notes.md' })
    await sync.fork(['copy'])
    await settle()
    expect(host.notices.map((n) => n.message)).toEqual(['Couldn’t copy Pressing notes.md: Pressing notes.md is open in another program.'])
    expect(copy.noteFile).toBe('Pressing notes.md')
    expect(sync.readOnly(copy)).toBe(true)
    expect(sync.info(copy).pending).toBe(true)
    // Typing in the first card saves its words; the waiting copy is not the note's card and changes nothing.
    copy.blocks = [para('Copy words')]
    changeCards()
    await settle()
    expect(files.ops('save')).toEqual([])
    a.blocks = [para('Gloss sleeve')]
    changeCards()
    await settle()
    expect(files.files.get('Pressing notes.md')!.content).toBe('Gloss sleeve\n')
    expect(copy.blocks).toEqual([para('Copy words')])
  })

  it('N4: a waiting copy FIRST in stored order (its file could not be made) is still not the note’s card: the file takes only the original’s words', async () => {
    files.put('Pressing notes.md', 'Matte sleeve\n')
    const a = cardOf('a', 'Pressing notes.md')
    sync.opened()
    await settle()
    // The copy comes before the original in stored order.
    const copy: NoteCard = { id: 'copy', noteFile: 'Pressing notes.md', blocks: a.blocks, editing: false }
    host.cardsNow.unshift(copy)
    host.history.unshift(rec('copy', 'Pressing notes.md', a.blocks))
    files.api.create = async () => ({ ok: false, error: 'busy', path: 'Pressing notes.md' })
    await sync.fork(['copy'])
    await settle()
    expect(sync.info(copy).pending).toBe(true)
    copy.blocks = [para('Copy words')]
    a.blocks = [para('Gloss sleeve')]
    changeCards()
    await settle()
    expect(files.files.get('Pressing notes.md')!.content).toBe('Gloss sleeve\n')
    // The copy's words change no file, then or later.
    copy.blocks = [para('Copy words, again')]
    changeCards()
    await settle()
    expect(files.files.get('Pressing notes.md')!.content).toBe('Gloss sleeve\n')
    expect(files.ops('save').map((c) => c.args[1])).toEqual(['Gloss sleeve\n'])
  })

  it('N4: a waiting copy FIRST in stored order whose file is still being made is not the note’s card either', async () => {
    files.put('Pressing notes.md', 'Matte sleeve\n')
    const a = cardOf('a', 'Pressing notes.md')
    sync.opened()
    await settle()
    const copy: NoteCard = { id: 'copy', noteFile: 'Pressing notes.md', blocks: a.blocks, editing: false }
    host.cardsNow.unshift(copy)
    host.history.unshift(rec('copy', 'Pressing notes.md', a.blocks))
    let made = () => {}
    const create = files.api.create
    files.api.create = async (...args) => {
      await new Promise<void>((r) => (made = r))
      return create(...args)
    }
    const forked = sync.fork(['copy'])
    copy.blocks = [para('Copy words')]
    a.blocks = [para('Gloss sleeve')]
    changeCards()
    await settle()
    expect(sync.info(copy).pending).toBe(true)
    expect(files.files.get('Pressing notes.md')!.content).toBe('Gloss sleeve\n')
    made()
    await forked
    await settle()
    expect(copy.noteFile).toBe('Pressing notes 2.md')
    expect(files.files.get('Pressing notes.md')!.content).toBe('Gloss sleeve\n')
  })
})

/** The words the board last stored for the card `id`, or undefined. */
const storedBlocks = (id: string): BlockNode[] | undefined => host.stored?.find((c) => c.id === id)?.blocks
const blocksOf = (markdown: string) => noteDocToBlocks(readNoteMarkdown(markdown))
const changed = (path: string, content: string) => {
  files.put(path, content)
  sync.heard({ type: 'note-changed', path, revision: files.rev(path), content, mtimeMs: 0 })
}

describe('S5: an edit’s typing stays told apart from the file as the edit found it', () => {
  it('a line typed and already saved, then saved over outside from an older copy, clashes: both lines stay, the outside one marked', async () => {
    files.put('N.md', 'Original line\n')
    const a = cardOf('a', 'N.md')
    sync.opened()
    await settle()
    a.editing = true
    a.blocks = blocksOf('Original line my draft\n')
    changeCards()
    await settle()
    expect(files.files.get('N.md')!.content).toBe('Original line my draft\n') // autosaved, the edit still open
    changed('N.md', 'Outside rewrite\n')
    await settle()
    expect(files.files.get('N.md')!.content).toBe('Original line my draft\nOutside rewrite\n')
    expect(sync.marked('N.md')).toEqual(['Outside rewrite'])
    // A later outside save on top of the merge is told apart from the merge, not from the edit's start: nothing doubles.
    changed('N.md', 'Original line my draft\nOutside rewrite\nThird\n')
    await settle()
    expect(files.files.get('N.md')!.content).toBe('Original line my draft\nOutside rewrite\nThird\n')
    // Once the edit ends, an outside change is an ordinary one (rule 67): it replaces the words, with Restore.
    a.editing = false
    sync.editEnded('N.md')
    await settle()
    changed('N.md', 'Fourth\n')
    await settle()
    expect(a.blocks).toEqual([para('Fourth')])
    expect(sync.badge('N.md')).toBe('outside')
  })

  it('a refused save (409) answered late merges the words typed while it was out', async () => {
    files.put('N.md', 'One\n\nTwo\n')
    const a = cardOf('a', 'N.md')
    sync.opened()
    await settle()
    a.editing = true
    let release = () => {}
    files.hold = new Promise<void>((r) => (release = r))
    a.blocks = blocksOf('One typed\n\nTwo\n')
    changeCards()
    await vi.advanceTimersByTimeAsync(600)
    expect(files.ops('save')).toHaveLength(1) // out, unanswered
    files.put('N.md', 'One\n\nTwo\n\nOutside\n') // so the save is stale
    a.blocks = blocksOf('One typed KEEPTHIS\n\nTwo\n')
    changeCards()
    files.hold = null
    release()
    await settle()
    expect(files.files.get('N.md')!.content).toBe('One typed KEEPTHIS\n\nTwo\n\nOutside\n')
    expect(markdownOfBlocks(a.blocks, undefined)).toContain('KEEPTHIS')
  })

  it('a clash on a bold line is marked by the words the card shows, not by its Markdown', async () => {
    files.put('N.md', '**Warm grain**\n\nLast\n')
    const a = cardOf('a', 'N.md')
    sync.opened()
    await settle()
    a.editing = true
    a.blocks = blocksOf('**Warm grain** mine\n\nLast\n')
    changed('N.md', '**Bright grain**\n\nLast\n')
    await settle()
    const saved = files.files.get('N.md')!.content
    expect(saved).toContain('**Warm grain** mine')
    expect(saved).toContain('**Bright grain**')
    expect(sync.marked('N.md')).toEqual(['Bright grain'])
    expect(host.merged.at(-1)!.marked).toEqual(['Bright grain'])
  })
})

describe('rule 69: the board keeps the words its cards last showed', () => {
  it('an outside change while idle asks the board to store the new words; opening does not; a delete outside does', async () => {
    files.put('N.md', 'Before\n')
    const a = cardOf('a', 'N.md')
    sync.opened()
    await settle()
    expect(host.stored).toBeNull() // reading the file on open is a refresh, not a change (S1)
    changed('N.md', 'After\n')
    await settle()
    expect(storedBlocks('a')).toEqual([para('After')])
    host.stored = null
    files.files.delete('N.md')
    sync.heard({ type: 'note-deleted', path: 'N.md' })
    expect(sync.badge('N.md')).toBe('missing')
    expect(storedBlocks('a')).toEqual([para('After')])
    expect(a.blocks).toEqual([para('After')])
  })

  it('a board that cannot be changed is not asked to store anything', async () => {
    files.put('N.md', 'Before\n')
    cardOf('a', 'N.md')
    sync.opened()
    await settle()
    host.isEditable = false
    changed('N.md', 'After\n')
    await settle()
    expect(host.stored).toBeNull()
  })
})

describe('empty note files (N17)', () => {
  it('a card of an empty file shows it empty and writes nothing; a card emptied by typing writes an empty file', async () => {
    files.put('Empty.md', '')
    const e = cardOf('e', 'Empty.md', [para('old words')])
    files.put('N.md', 'Words\n')
    const a = cardOf('a', 'N.md')
    sync.opened()
    await settle()
    expect(e.blocks).toEqual(blocksOf(''))
    expect(files.ops('save')).toEqual([])
    a.editing = true
    a.blocks = [{ type: 'paragraph' }]
    changeCards()
    await settle()
    expect(files.files.get('N.md')!.content).toBe('')
  })
})

/** Hand-written notes. Each has the word "harbour" once, on a line of its own kind; the rest is what must keep its bytes. */
const HAND_WRITTEN: Record<string, string> = {
  'Windows line endings': 'Low water\r\nat the harbour\r\n\r\nHigh water\r\n',
  'no newline at the end': 'Low water\n\nAt the harbour',
  'odd spacing': '\n\nLow   water  \nstill low\n\n\n\nAt the harbour\n\n\n',
  'a setext heading left alone': 'Tides\n=====\n\nAt the harbour\n\nWinds\n-----\n',
  'star and plus lists': '* Rope\n* Net at the harbour\n* Lamp\n\nThen\n\n+ Salt\n+ Oil\n',
  'nested and numbered lists': '3) Rope\n4) Net\n   - Dry\n5) Lamp at the harbour\n',
  'a checklist': '* [x] Rope\n* [ ] Net at the harbour\n',
  'front matter': '---\ntags: [tide]\n---\n\nAt the harbour\n',
  'a table': '| Side | Tide |\n|:-----|-----:|\n| A    | low  |\n\nAt the harbour\n',
  'fenced code': '~~~js\nconst tide = 1\n~~~\n\nAt the harbour\n\n```\nlow\n```\n',
  'other HTML': 'Low <kbd>w</kbd> water\n\n<!-- ask -->\n\nAt the harbour\n',
  'links': '[Tide table](https://example.com/tide "Today") and <https://example.com/x>\n\nSee [[Winds|the winds]]\n\nAt the harbour\n',
  'emphasis with underscores': '__Low__ _water_\n\nAt the harbour\n',
  'a quote': '>Low water\n>\n>At the harbour\n',
  'a font on another line': '<span data-font="Playfair Display">Tide</span>\n\nAt the harbour\n',
  'every font on other lines': `${['sans', 'serif', 'mono', 'hand', 'display'].map((f) => `<span data-font="${f}">Tide</span> table`).join('\n\n')}\n\nAt the harbour\n`,
  'a font in other list items and a quote': '* <span data-font="display">Rope</span>\n* Net at the harbour\n\n> <span data-font="display">Tide</span>\n',
  'a font in a heading': '# <span data-font="serif">Tides</span>\n\nAt the harbour\n',
}

/** Files with no word to change: what they show can only be left, or typed over. */
const NOTHING_TO_CHANGE: Record<string, string> = {
  'a single Windows line ending': '\r\n',
  'a blank line': '\n',
  'blank lines only': '\n\n\n',
  'spaces only': '  \n\t\n',
  'an empty file': '',
  'one word in a font': '<span data-font="display">Tide</span>\n',
  'only front matter': '---\ntags: [tide]\n---\n',
}

const CARD_FONTS = [undefined, ...FONT_IDS]

describe('a card that shows exactly what its file shows is not changed', () => {
  /** Opens a card of `font` on a note holding `source`, its words kept as the editor keeps them. */
  async function open(source: string, font: FontId | undefined) {
    host.showBlocks = (id, blocks) => {
      const c = host.cardsNow.find((x) => x.id === id)
      if (c) c.blocks = blocksOfText(withBlocks({ ...rec(id, c.noteFile, []), ...(c.font && { font: c.font }) }, blocks))
    }
    files.put('N.md', source)
    const a: NoteCard = { id: 'a', noteFile: 'N.md', ...(font && { font }), blocks: [para('cached words')], editing: false }
    host.cardsNow.push(a)
    host.history.push({ ...rec('a', 'N.md', a.blocks), ...(font && { font }) })
    sync.opened()
    await settle()
    return a
  }
  const onDisk = () => files.files.get('N.md')!.content
  const look = async () => {
    changeCards()
    await sync.flush()
    await settle()
  }
  const expectUntouched = (source: string) => {
    expect(sync.unwritten).toBe(false)
    expect(sync.saving).toBe(false)
    expect(sync.hasLocalChanges()).toBe(false)
    expect(files.ops('save')).toEqual([])
    expect(onDisk()).toBe(source)
  }

  for (const font of CARD_FONTS) {
    describe(`on a card in ${font ?? 'the default font'}`, () => {
      it.each(Object.entries({ ...HAND_WRITTEN, ...NOTHING_TO_CHANGE }))('%s: untouched, nothing is written and nothing is asked', async (_, source) => {
        const a = await open(source, font)
        expectUntouched(source)
        // As the page hides, and as an edit that begins and ends with nothing typed.
        await look()
        a.editing = true
        a.blocks = blocksOfText({ font, ...contentOfBlocks(blocksOfDoc(docFromBlocks(a.blocks)), a) })
        await look()
        a.editing = false
        sync.editEnded('N.md')
        await settle()
        expectUntouched(source)
      })

      it.each(Object.entries(HAND_WRITTEN))('%s: one word changed, only that word differs, and changed back the bytes are the file’s again', async (_, source) => {
        const a = await open(source, font)
        const shown = a.blocks
        const changedTo = JSON.parse(JSON.stringify(shown).replace('harbour', 'quayside')) as BlockNode[]
        // Taken back before it is written.
        a.blocks = changedTo
        changeCards()
        await vi.advanceTimersByTimeAsync(100)
        expect(sync.unwritten).toBe(true)
        a.blocks = shown
        await look()
        expectUntouched(source)
        // Written, then taken back.
        a.blocks = changedTo
        await look()
        expect(onDisk()).toBe(source.replace('harbour', 'quayside'))
        a.blocks = shown
        await look()
        expect(onDisk()).toBe(source)
        expect(sync.unwritten).toBe(false)
      })

      it.each(Object.entries(NOTHING_TO_CHANGE))('%s: typed into and taken back before it is written, nothing is written', async (_, source) => {
        const a = await open(source, font)
        const shown = a.blocks
        a.blocks = [...shown, para('More')]
        changeCards()
        await vi.advanceTimersByTimeAsync(100)
        expect(sync.unwritten).toBe(true)
        a.blocks = shown
        await look()
        expectUntouched(source)
        a.blocks = [...shown, para('More')]
        await look()
        expect(onDisk()).toContain('More')
        expect(sync.unwritten).toBe(false)
      })
    })
  }

  it('a change outside while the card shows its file exactly is taken, not merged with words nobody typed', async () => {
    const a = await open('<span data-font="display">Tide</span>\n', 'display')
    changed('N.md', 'Ebb\n')
    await settle()
    expect(a.blocks).toEqual([para('Ebb')])
    expect(sync.badge('N.md')).toBe('outside')
    expect(files.ops('save')).toEqual([])
  })

  it.each([
    ['a blank line, over an empty file', '\r\n', ''],
    ['an empty file, over a blank line', '', '\r\n'],
    ['a font the card has too, over plain words', '<span data-font="display">Tide</span>\n', 'Tide\n'],
    ['plain words, over a font the card has too', 'Tide\n', '<span data-font="display">Tide</span>\n'],
  ])('Restore still brings the words before back byte for byte: %s', async (_, before, after) => {
    const a = await open(before, 'display')
    changed('N.md', after)
    await settle()
    expect(sync.outsideBefore('N.md')).toBe(before)
    sync.restoring('N.md')
    host.showBlocks('a', noteDocToBlocks(readNoteMarkdown(before), a.font))
    sync.dismissOutside('N.md')
    await look()
    expect(onDisk()).toBe(before)
    expect(sync.unwritten).toBe(false)
  })
})

describe('rule 67: Restore', () => {
  it('writes the words before back byte for byte, CRLF line endings included', async () => {
    files.put('N.md', 'One\r\nTwo\r\n')
    const a = cardOf('a', 'N.md')
    sync.opened()
    await settle()
    changed('N.md', 'One\nThree\n')
    await settle()
    expect(a.blocks).toEqual([{ type: 'paragraph', content: [{ text: 'One' }, { type: 'hardBreak' }, { text: 'Three' }] }])
    // As the editor restores: the words before shown on the card as an edit.
    sync.restoring('N.md')
    a.blocks = blocksOfText(withBlocks(host.history[0]!, blocksOf(sync.outsideBefore('N.md')!)))
    sync.dismissOutside('N.md')
    changeCards()
    await settle()
    expect(files.files.get('N.md')!.content).toBe('One\r\nTwo\r\n')
    // Typing after it writes over the restored file, its line endings kept.
    a.blocks = blocksOf('One\r\nTwo, typed\r\n')
    changeCards()
    await settle()
    expect(files.files.get('N.md')!.content).toBe('One\r\nTwo, typed\r\n')
  })
})

describe('refusals a person is told about (N18, N19)', () => {
  it('a delete whose file another program holds keeps the file and says so', async () => {
    files.put('Pressing notes.md', 'Words\n')
    files.held.add('Pressing notes.md')
    cardOf('a', 'Pressing notes.md')
    sync.opened()
    await settle()
    host.cardsNow = []
    changeCards('delete')
    await settle()
    expect(files.files.has('Pressing notes.md')).toBe(true)
    expect(host.notices).toEqual([{ kind: 'error', message: 'Pressing notes.md is open in another program and stayed in notes/.' }])
  })

  it('an Undo whose file is held stays quiet', async () => {
    files.put('N.md', 'Words\n')
    files.held.add('N.md')
    const a = cardOf('a', 'N.md')
    sync.opened()
    await settle()
    sync.adopt('N.md', 'Words\n', files.rev('N.md'), { owned: true })
    host.cardsNow = []
    changeCards('history')
    await settle()
    expect(host.notices).toEqual([])
    host.cardsNow = [a]
  })

  it('a typed file name with a character no file may hold, or nothing usable, is refused rather than replaced', () => {
    expect(noteNameRefusal('???')).toBe('A file name can’t contain “?”.')
    expect(noteNameRefusal('a/b:c')).toBe('A file name can’t contain “/” or “:”.')
    expect(noteNameRefusal('CON')).toBe('This name can’t be used for a file.')
    expect(noteNameRefusal('...')).toBe('This name can’t be used for a file.')
    expect(noteNameRefusal('Note')).toBeNull()
    expect(noteNameRefusal('Pressing notes')).toBeNull()
  })

  it('a rename refused because the note is held names the note as it is named now', () => {
    expect(noteRefusalSentence({ ok: false, error: 'busy', path: 'albums/Old name.md' }, 'New name')).toBe('Old name.md is open in another program.')
    expect(noteRefusalSentence({ ok: false, error: 'busy' }, 'New name')).toBe('New name.md is open in another program.')
  })
})

/**
 * Holds every read of `path` until the returned function is called; the held reads then answer from the
 * files as they are at that moment. `asked` counts the reads asked for, held or not.
 */
function holdReads(path: string): { release: () => void; asked: () => number } {
  let open = () => {}
  const gate = new Promise<void>((r) => (open = r))
  let held = true
  let asked = 0
  const read = files.api.read
  files.api.read = async (p) => {
    if (p === path) asked++
    if (p === path && held) await gate
    return read(p)
  }
  return {
    release: () => {
      held = false
      open()
    },
    asked: () => asked,
  }
}

describe('N5: words typed into a note are never replaced by the first reading of its file', () => {
  it('N5.1: until the first read answers, the card cannot be changed, so nothing typed is replaced; once read, typing saves', async () => {
    files.put('Pressing notes.md', 'Gloss sleeve\n')
    const a = cardOf('a', 'Pressing notes.md', [para('Matte sleeve')]) // the words the board stored
    const reads = holdReads('Pressing notes.md')
    sync.opened()
    await settle()
    expect(reads.asked()).toBe(1)
    // As the editor does (`canEditText`): the card is typed into only when it can be changed. Type, then pause.
    const couldType = !sync.readOnly(a)
    if (couldType) {
      a.editing = true
      a.blocks = [para('Matte sleeve, typed before the read')]
      changeCards()
      await settle()
    }
    reads.release()
    await settle()
    // Nothing typed is lost: words that could be typed are on the card and in the file.
    if (couldType) {
      expect(markdownOfBlocks(a.blocks, undefined)).toContain('typed before the read')
      expect(files.files.get('Pressing notes.md')!.content).toContain('typed before the read')
    }
    expect(couldType).toBe(false)
  })

  it('N5.1, N5.2, N5.4: while the read is out the card shows its stored words, is the note’s card, and opening writes nothing; then it shows the file and can be changed', async () => {
    files.put('Pressing notes.md', 'Gloss sleeve\n')
    const a = cardOf('a', 'Pressing notes.md', [para('Matte sleeve')])
    const reads = holdReads('Pressing notes.md')
    sync.opened()
    await settle()
    expect(sync.readOnly(a)).toBe(true)
    expect(sync.info(a)).toEqual({ path: 'Pressing notes.md', missing: false, pending: false, reading: true, outside: null })
    expect(sync.badge('Pressing notes.md')).toBeNull()
    expect(a.blocks).toEqual([para('Matte sleeve')])
    expect(blocksOfText(host.history[0]!)).toEqual([para('Matte sleeve')])
    reads.release()
    await settle()
    expect(sync.readOnly(a)).toBe(false)
    expect(sync.info(a).reading).toBe(false)
    expect(a.blocks).toEqual([para('Gloss sleeve')])
    expect(blocksOfText(host.history[0]!)).toEqual([para('Gloss sleeve')])
    // Opening wrote nothing and asked the board to store nothing (S1).
    expect(files.ops('save')).toEqual([])
    expect(host.stored).toBeNull()
    expect(host.notices).toEqual([])
    a.editing = true
    a.blocks = [para('Gloss sleeve, typed after the read')]
    changeCards()
    await settle()
    expect(files.files.get('Pressing notes.md')!.content).toBe('Gloss sleeve, typed after the read\n')
  })

  it('N5.2: a card whose file is not there is missing once the read answers, as before', async () => {
    const a = cardOf('a', 'Gone.md', [para('last known words')])
    const reads = holdReads('Gone.md')
    sync.opened()
    await settle()
    expect(sync.readOnly(a)).toBe(true)
    expect(sync.badge('Gone.md')).toBeNull()
    reads.release()
    await settle()
    expect(sync.readOnly(a)).toBe(true)
    expect(sync.badge('Gone.md')).toBe('missing')
    expect(a.blocks).toEqual([para('last known words')])
  })

  it('N5.2: a read that fails (Yuriful cannot be reached) leaves the card unchangeable, with nothing said, until a read 2 s later succeeds', async () => {
    files.put('N.md', 'File words\n')
    const a = cardOf('a', 'N.md', [para('Stored words')])
    const read = files.api.read
    let failing = true
    let asked = 0
    files.api.read = async (p) => {
      asked++
      if (failing) throw new TypeError('Failed to fetch')
      return read(p)
    }
    sync.opened()
    await vi.advanceTimersByTimeAsync(10)
    expect(asked).toBe(1)
    expect(sync.readOnly(a)).toBe(true)
    expect(sync.badge('N.md')).toBeNull()
    await vi.advanceTimersByTimeAsync(2000)
    expect(asked).toBe(2) // read again by itself, every 2 s while the board names the note
    expect(sync.readOnly(a)).toBe(true)
    expect(a.blocks).toEqual([para('Stored words')])
    expect(host.notices).toEqual([])
    failing = false
    await vi.advanceTimersByTimeAsync(2000)
    expect(sync.readOnly(a)).toBe(false)
    expect(a.blocks).toEqual([para('File words')])
    expect(files.ops('save')).toEqual([])
  })

  it('N5.3: a note whose words the tab already has (Insert existing note…, Choose file…, Create Markdown note, a copy’s file) can be changed at once, with no read', async () => {
    files.put('Placed.md', 'Placed words\n')
    const reads = holdReads('Placed.md')
    sync.opened()
    await settle()
    // As the editor places it: the words it read are adopted before the card names the note.
    sync.adopt('Placed.md', 'Placed words\n', files.rev('Placed.md'))
    const p = cardOf('p', 'Placed.md', [para('Placed words')])
    expect(sync.readOnly(p)).toBe(false)
    expect(sync.info(p).reading).toBe(false)
    changeCards()
    await settle()
    expect(reads.asked()).toBe(0)
    p.editing = true
    p.blocks = [para('Placed words, typed')]
    changeCards()
    await settle()
    expect(files.files.get('Placed.md')!.content).toBe('Placed words, typed\n')
  })

  it('N5.3: a copy made of a card still being read gets its file and can be changed at once; the original waits for its read', async () => {
    files.put('N.md', 'File words\n')
    const a = cardOf('a', 'N.md', [para('Stored words')])
    const reads = holdReads('N.md')
    sync.opened()
    await settle()
    const copy = cardOf('copy', 'N.md', a.blocks)
    await sync.fork(['copy'])
    await settle()
    expect(copy.noteFile).toBe('N 2.md')
    expect(files.files.get('N 2.md')!.content).toBe('Stored words') // the words the card shows, written fresh
    expect(sync.readOnly(copy)).toBe(false)
    expect(sync.readOnly(a)).toBe(true)
    reads.release()
    await settle()
    expect(sync.readOnly(a)).toBe(false)
    expect(a.blocks).toEqual([para('File words')])
    expect(copy.blocks).toEqual([para('Stored words')])
    expect(files.files.get('N.md')!.content).toBe('File words\n')
  })

  it('N5.2: a note renamed in this tab before its first read is read at its new name, and its card can then be changed', async () => {
    files.put('Old.md', 'File words\n')
    const a = cardOf('a', 'Old.md', [para('Stored words')])
    const reads = holdReads('Old.md')
    sync.opened()
    await settle()
    // As the editor renames: the server moves the file, then the tab follows (T9).
    files.files.set('New.md', files.files.get('Old.md')!)
    files.files.delete('Old.md')
    sync.renamed('Old.md', 'New.md')
    host.repoint('Old.md', 'New.md')
    expect(sync.readOnly(a)).toBe(true)
    reads.release()
    await settle()
    expect(a.noteFile).toBe('New.md')
    expect(sync.readOnly(a)).toBe(false)
    expect(a.blocks).toEqual([para('File words')])
    expect(sync.badge('New.md')).toBeNull()
    a.blocks = [para('Typed at the new name')]
    changeCards()
    await settle()
    expect(files.files.get('New.md')!.content).toBe('Typed at the new name\n')
    expect(files.files.has('Old.md')).toBe(false)
  })

  it('N5.1: a card naming a note before opened() has run is read-only and marked reading until its first read answers', async () => {
    files.put('Pressing notes.md', 'Gloss sleeve\n')
    const a = cardOf('a', 'Pressing notes.md', [para('Matte sleeve')])
    // Before opened() (or adopt) runs, the synchronizer has no record of the note and no read has started.
    expect(files.ops('read')).toEqual([])
    expect(sync.readOnly(a)).toBe(true)
    expect(sync.info(a)).toEqual({ path: 'Pressing notes.md', missing: false, pending: false, reading: true, outside: null })
    // Once opened and its first read answers, the same card shows the file and can be changed.
    sync.opened()
    await settle()
    expect(files.ops('read')).toHaveLength(1)
    expect(sync.readOnly(a)).toBe(false)
    expect(sync.info(a)).toEqual({ path: 'Pressing notes.md', missing: false, pending: false, reading: false, outside: null })
    expect(a.blocks).toEqual([para('Gloss sleeve')])
  })

  it('N5.1: a note card added on an open board (as by an accepted proposal) is read-only and marked reading before its deferred read starts, and changeable once read', async () => {
    files.put('Proposed.md', 'File words\n')
    const reads = holdReads('Proposed.md')
    sync.opened()
    await settle()
    // As Editor.acceptProposal -> commit does: cardsChanged('edit') schedules reconcile on a 0 ms timer,
    // and syncState() / canEditText read info() and readOnly() synchronously before that timer runs.
    const p = cardOf('p', 'Proposed.md', [para('Proposed words')])
    changeCards('edit')
    expect(reads.asked()).toBe(0)
    expect(sync.readOnly(p)).toBe(true)
    expect(sync.info(p)).toEqual({ path: 'Proposed.md', missing: false, pending: false, reading: true, outside: null })
    // Once the timer runs, the read starts and the card stays read-only until it answers.
    await vi.advanceTimersByTimeAsync(0)
    expect(reads.asked()).toBe(1)
    expect(sync.readOnly(p)).toBe(true)
    expect(sync.info(p).reading).toBe(true)
    reads.release()
    await settle()
    expect(sync.readOnly(p)).toBe(false)
    expect(sync.info(p)).toEqual({ path: 'Proposed.md', missing: false, pending: false, reading: false, outside: null })
    expect(p.blocks).toEqual([para('File words')])
  })
})

describe('lineDiff', () => {
  it('shows removed and added lines with one line of context and a gap', () => {
    expect(lineDiff('a\nb\nc\nd\ne\n', 'a\nb\nc\nd\nE\n')).toEqual([
      { kind: 'gap', text: '' },
      { kind: 'same', text: 'd' },
      { kind: 'removed', text: 'e' },
      { kind: 'added', text: 'E' },
    ])
  })
})
