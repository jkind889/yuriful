/**
 * Shared fixture and fakes for Step 7c Editor proposal tests (`Editor.proposals.rules.test.ts` and
 * `Editor.proposalsAccept.rules.test.ts`). Builds a realistic studio moodboard (Sleeves and Notes
 * frames, a captioned cover photo, a bare back photo, pressing notes, a note card, a loose card, a
 * locked card and a wire) and uses the real `readDraft` from `src/model/proposals/` to mint valid
 * stored proposals.
 */
import { vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import { readDraft } from '../model/proposals/index.ts'
import type { DraftChange, DraftImage, Proposal, ProposalItem } from '../model/proposals/index.ts'
import type { BoardDoc, FrameRecord, FrameWireRecord, ObjectRecord, Scene, StoredAsset } from '../model/types.ts'
import { imageFileName } from '../model/vaultNames.ts'
import type { NoteApi } from '../persistence/noteApi.ts'
import type { ProposalsApi } from '../persistence/proposalsClient.ts'
import type {
  NoteDeleteAnswer,
  NoteReadAnswer,
  NoteWriteAnswer,
  ProposalOutcomeEntry,
  ProposalOutcomesAnswer,
} from '../persistence/vaultApi.ts'
import { Editor } from './Editor.ts'
import { idOf } from './objects.ts'
import { canvasOf, tick } from './testing/drive.ts'
import { ActiveSelection } from './testing/fakeFabric.ts'
import type { FakeObject } from './testing/fakeFabric.ts'
import { FakeAssets, FakeCardMeasurer, SpyStore, deferred } from './testing/fakes.ts'
import type { Deferred } from './testing/fakes.ts'

export const BOARD_FILE = 'Studio sleeves.board.jsonl'
export const OTHER_BOARD_FILE = 'Tour poster.board.jsonl'
export const BOARD_ID = 'board-studio'

export const PRESSING_NOTE = 'Pressing notes.md'
export const PRESSING_NOTE_WORDS = '# Pressing notes\n\nTest pressing due 14 March\n'
export const LINER_NOTE = 'Liner notes.md'
export const LINER_NOTE_WORDS = 'Side A opens softly.\n\nWarm tape hiss on track two.\n'

export const COVER_ASSET: StoredAsset = {
  id: 'asset-cover',
  name: 'cover-300x200.png',
  type: 'image/png',
  bytes: new Uint8Array([137, 80, 78, 71, 1, 2, 3]).buffer,
}
export const BACK_ASSET: StoredAsset = {
  id: 'asset-back',
  name: 'back-200x200.png',
  type: 'image/png',
  bytes: new Uint8Array([137, 80, 78, 71, 4, 5, 6]).buffer,
}
export const INSERT_ASSET: StoredAsset = {
  id: 'asset-insert',
  name: 'insert-400x300.png',
  type: 'image/png',
  bytes: new Uint8Array([137, 80, 78, 71, 7, 8, 9]).buffer,
}
export const INSERT_FILE = imageFileName(INSERT_ASSET)

export function makeMoodboardDoc(overrides: Partial<BoardDoc> = {}): BoardDoc {
  const frames: FrameRecord[] = [
    { id: 'f-sleeves', name: 'Sleeves', code: 'F3', left: 0, top: 0, width: 640, height: 520 },
    { id: 'f-notes', name: 'Notes', code: 'F4', left: 760, top: 0, width: 500, height: 480 },
  ]
  const objects: ObjectRecord[] = [
    {
      type: 'image',
      id: 'im-cover',
      code: 'K4',
      frameId: 'f-sleeves',
      assetId: COVER_ASSET.id,
      left: 40,
      top: 40,
      angle: 0,
      scaleX: 1,
      scaleY: 1,
      sourceWidth: 300,
      sourceHeight: 200,
    },
    {
      type: 'text',
      id: 'cp-cover',
      code: 'C6',
      frameId: 'f-sleeves',
      captionOf: 'im-cover',
      text: 'First pressing sleeve',
      left: 40,
      top: 252,
      angle: 0,
      width: 300,
      fontSize: 16,
    },
    {
      type: 'image',
      id: 'im-back',
      code: 'M7',
      frameId: 'f-sleeves',
      assetId: BACK_ASSET.id,
      left: 380,
      top: 40,
      angle: 0,
      scaleX: 1,
      scaleY: 1,
      sourceWidth: 200,
      sourceHeight: 200,
    },
    {
      type: 'text',
      id: 'tx-notes',
      code: 'GQ',
      frameId: 'f-notes',
      text: 'Pressing notes\nCheck inner sleeve weight',
      left: 790,
      top: 40,
      angle: 0,
      width: 288,
      fontSize: 20,
      surface: 'card',
    },
    {
      type: 'text',
      id: 'nt-pressing',
      code: 'N3',
      frameId: 'f-notes',
      text: 'Pressing notes\nTest pressing due 14 March',
      headings: [1],
      noteFile: PRESSING_NOTE,
      left: 790,
      top: 180,
      angle: 0,
      width: 288,
      fontSize: 20,
      surface: 'card',
    },
    {
      type: 'text',
      id: 'tx-loose',
      code: 'X9',
      text: 'Gatefold matte stock',
      left: 40,
      top: 600,
      angle: 0,
      width: 288,
      fontSize: 20,
      surface: 'card',
    },
    {
      type: 'text',
      id: 'tx-locked',
      code: 'L2',
      frameId: 'f-sleeves',
      text: 'Approved proof',
      left: 40,
      top: 380,
      angle: 0,
      width: 240,
      fontSize: 20,
      locked: true,
    },
  ]
  const wires: FrameWireRecord[] = [
    { id: 'w-1', fromFrameId: 'f-sleeves', fromEdge: 'right', toFrameId: 'f-notes', toEdge: 'left', arrow: true },
  ]
  return {
    ...createEmptyDoc(),
    title: 'Studio sleeves',
    frames,
    objects,
    wires,
    ...overrides,
  }
}

export class FakeNoteApi {
  readonly files = new Map<string, { content: string; rev: number }>()
  readonly bin = new Map<string, { path: string; content: string }>()
  readonly calls: Array<{ op: 'list' | 'read' | 'create' | 'save' | 'rename' | 'remove' | 'restore'; args: unknown[] }> = []
  private readonly readHolds = new Map<string, Deferred<NoteReadAnswer>>()
  private seq = 0

  constructor(initial: Record<string, string> = { [PRESSING_NOTE]: PRESSING_NOTE_WORDS, [LINER_NOTE]: LINER_NOTE_WORDS }) {
    for (const [p, content] of Object.entries(initial)) this.put(p, content)
  }

  holdRead(path: string): Deferred<NoteReadAnswer> {
    const d = deferred<NoteReadAnswer>()
    this.readHolds.set(path, d)
    return d
  }

  put(path: string, content: string) {
    this.files.set(path, { content, rev: ++this.seq })
  }

  words(path: string): string | null {
    return this.files.get(path)?.content ?? null
  }

  readonly api: NoteApi = {
    list: async () => {
      this.calls.push({ op: 'list', args: [] })
      return {
        ok: true,
        notes: [...this.files].map(([path, f]) => ({
          path,
          firstLine: f.content.split('\n')[0] ?? '',
          modifiedAt: 1000,
          size: f.content.length,
        })),
        deleted: [],
      }
    },
    read: async (path): Promise<NoteReadAnswer> => {
      this.calls.push({ op: 'read', args: [path] })
      const held = this.readHolds.get(path)
      if (held) {
        this.readHolds.delete(path)
        return held.promise
      }
      const f = this.files.get(path)
      if (!f) return { ok: false, error: 'not-found', path }
      return { ok: true, path, content: f.content, revision: `r${f.rev}`, size: f.content.length, modifiedAt: 1000 }
    },
    create: async (name, content, unique): Promise<NoteWriteAnswer> => {
      this.calls.push({ op: 'create', args: [name, content, unique] })
      const path = name.endsWith('.md') ? name : `${name}.md`
      this.put(path, content)
      return { ok: true, path, revision: `r${this.seq}`, modifiedAt: 1000, size: content.length }
    },
    save: async (path, content, baseRevision): Promise<NoteWriteAnswer> => {
      this.calls.push({ op: 'save', args: [path, content, baseRevision] })
      const f = this.files.get(path)
      if (!f) return { ok: false, error: 'not-found', path }
      if (`r${f.rev}` !== baseRevision) return { ok: false, error: 'conflict', path, content: f.content, revision: `r${f.rev}` }
      this.put(path, content)
      return { ok: true, path, revision: `r${this.seq}`, modifiedAt: 1000, size: content.length }
    },
    rename: async () => {
      this.calls.push({ op: 'rename', args: [] })
      return { ok: false, error: 'busy' }
    },
    remove: async (path, opts): Promise<NoteDeleteAnswer> => {
      this.calls.push({ op: 'remove', args: [path, opts] })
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
      return { ok: true, path: b.path, binId, revision: `r${this.seq}` }
    },
  }
}

export interface ListCall {
  boardFile: string
  state?: 'pending' | 'all'
}

export interface DecideCall {
  boardFile: string
  id: string
  outcomes: ProposalOutcomeEntry[]
}

export type FakeListAnswer = Awaited<ReturnType<ProposalsApi['list']>>

export interface ImageCall {
  id: string
  file: string
}

/**
 * In-memory fake `ProposalsApi` that records every `list`, `decide` and `image` call, serves
 * proposed images via `list`'s `images` and `image(id, file)` (T39), applies outcomes to stored
 * proposals when not overridden, and lets tests inject deferred answers, errors or refusals.
 */
export class FakeProposalsApi {
  proposals: Proposal[] = []
  /** Asset files known to this fake vault's `assets/` folder (T39). `file: null` simulates a missing file. */
  readonly images = new Map<string, { file: string | null; asset?: StoredAsset }>([
    [INSERT_ASSET.id, { file: INSERT_FILE, asset: INSERT_ASSET }],
  ])
  readonly listCalls: ListCall[] = []
  readonly decideCalls: DecideCall[] = []
  readonly imageCalls: ImageCall[] = []
  private readonly listQueue: Array<() => Promise<FakeListAnswer>> = []
  private readonly decideQueue: Array<() => Promise<ProposalOutcomesAnswer>> = []
  private readonly imageQueue: Array<() => Promise<StoredAsset | null>> = []
  listHandler: ((boardFile: string, state?: 'pending' | 'all') => Promise<FakeListAnswer>) | null = null
  decideHandler: ((boardFile: string, id: string, outcomes: readonly ProposalOutcomeEntry[]) => Promise<ProposalOutcomesAnswer>) | null = null

  enqueueList(reply: () => Promise<FakeListAnswer>) {
    this.listQueue.push(reply)
  }

  enqueueListDeferred(): Deferred<FakeListAnswer> {
    const d = deferred<FakeListAnswer>()
    this.listQueue.push(() => d.promise)
    return d
  }

  enqueueDecide(reply: () => Promise<ProposalOutcomesAnswer>) {
    this.decideQueue.push(reply)
  }

  enqueueDecideDeferred(): Deferred<ProposalOutcomesAnswer> {
    const d = deferred<ProposalOutcomesAnswer>()
    this.decideQueue.push(() => d.promise)
    return d
  }

  enqueueImage(reply: () => Promise<StoredAsset | null>) {
    this.imageQueue.push(reply)
  }

  enqueueImageDeferred(): Deferred<StoredAsset | null> {
    const d = deferred<StoredAsset | null>()
    this.imageQueue.push(() => d.promise)
    return d
  }

  imagesFor(list: readonly Proposal[]): Array<[string, string | null]> {
    const ids = new Set<string>()
    for (const p of list) {
      for (const item of p.items) {
        if (item.kind === 'add-image') ids.add(item.asset)
      }
    }
    return [...ids].map((id) => [id, this.images.get(id)?.file ?? null])
  }

  applyOutcomes(id: string, outcomes: readonly ProposalOutcomeEntry[], at = 1_765_000_050_000): Proposal | null {
    const prop = this.proposals.find((p) => p.id === id)
    if (!prop) return null
    const byN = new Map(outcomes.map((o) => [o.n, o]))
    const next: Proposal = {
      ...prop,
      items: prop.items.map((item) => {
        const entry = byN.get(item.n)
        if (!entry || item.outcome) return item
        return {
          ...item,
          outcome: { state: entry.state, at, ...(entry.made !== undefined && { made: entry.made }) },
        }
      }),
    }
    this.proposals = this.proposals.map((p) => (p.id === id ? next : p))
    return next
  }

  readonly api: ProposalsApi = {
    video: async () => null,
    list: async (boardFile, state) => {
      this.listCalls.push({ boardFile, ...(state !== undefined && { state }) })
      const next = this.listQueue.shift()
      if (next) return next()
      if (this.listHandler) return this.listHandler(boardFile, state)
      const list = state === 'all' ? this.proposals : this.proposals.filter((p) => p.items.some((i) => !i.outcome))
      return { ok: true, proposals: structuredClone(list), images: this.imagesFor(list) }
    },
    decide: async (boardFile, id, outcomes) => {
      this.decideCalls.push({ boardFile, id, outcomes: structuredClone([...outcomes]) })
      const next = this.decideQueue.shift()
      if (next) return next()
      if (this.decideHandler) return this.decideHandler(boardFile, id, outcomes)
      const updated = this.applyOutcomes(id, outcomes)
      if (!updated) return { ok: false, error: 'not-found', detail: 'Proposal not found.' }
      return { ok: true, proposal: structuredClone(updated) }
    },
    image: async (id, file) => {
      this.imageCalls.push({ id, file })
      const next = this.imageQueue.shift()
      if (next) return next()
      const entry = this.images.get(id)
      if (!entry || entry.file !== file || !entry.asset) return null
      return entry.asset
    },
  }
}

export class VaultSpyStore extends SpyStore {
  readonly proposals?: ProposalsApi
  readonly notes?: NoteApi
  file: string | null

  constructor(
    stored: ConstructorParameters<typeof SpyStore>[0],
    opts: { file?: string | null; proposals?: ProposalsApi; notes?: NoteApi } = {},
  ) {
    super(stored)
    this.file = opts.file === undefined ? BOARD_FILE : opts.file
    if (opts.proposals) this.proposals = opts.proposals
    if (opts.notes) this.notes = opts.notes
  }

  boardFile(): string | null {
    return this.file
  }
}

let proposalSeq = 0

/** Builds a valid stored `Proposal` from agent `DraftChange`s using the real `readDraft`. */
export function buildProposal(
  doc: BoardDoc,
  changes: DraftChange[],
  opts: {
    id?: string
    at?: number
    reason?: string
    author?: string
    notes?: FakeNoteApi
    images?: ReadonlyMap<string, DraftImage>
    outcomes?: Record<number, { state: 'accepted' | 'rejected'; at?: number; made?: string }>
  } = {},
): Proposal {
  const defaultImages = new Map<string, DraftImage>([
    ['insert.png', { asset: INSERT_ASSET.id, width: 400, height: 300 }],
  ])
  const draft = readDraft(changes, {
    board: doc,
    noteWords: (file) => opts.notes?.words(file) ?? (file === PRESSING_NOTE ? PRESSING_NOTE_WORDS : file === LINER_NOTE ? LINER_NOTE_WORDS : null),
    images: opts.images ?? defaultImages,
    imageFiles: new Map([
      [COVER_ASSET.id, COVER_ASSET.name],
      [BACK_ASSET.id, BACK_ASSET.name],
      [INSERT_ASSET.id, INSERT_ASSET.name],
    ]),
  })
  if (!draft.ok) throw new Error(`buildProposal readDraft refused: ${draft.refusals.join('; ')}`)
  const items: ProposalItem[] = draft.items.map((item) => {
    const out = opts.outcomes?.[item.n]
    return out ? { ...item, outcome: { state: out.state, at: out.at ?? 1_765_000_010_000, ...(out.made !== undefined && { made: out.made }) } } : item
  })
  const seq = ++proposalSeq
  return {
    v: 1,
    id: opts.id ?? `prop-${seq}`,
    board: BOARD_ID,
    author: { kind: 'agent', name: opts.author ?? 'Codex' },
    run: `run-${seq}`,
    at: opts.at ?? 1_765_000_000_000 + seq * 1000,
    reason: opts.reason ?? 'Tidy the sleeve spread',
    base: 'rev-seed',
    items,
  }
}

export interface SetupOptions {
  doc?: BoardDoc
  proposals?: Proposal[]
  withProposalsApi?: boolean
  withNotesApi?: boolean
  boardFile?: string | null
  holdLoad?: boolean
  notes?: Record<string, string>
}

export async function setupProposalEditor(host: HTMLElement, opts: SetupOptions = {}) {
  const doc = opts.doc ?? makeMoodboardDoc()
  const fakeProposals = new FakeProposalsApi()
  if (opts.proposals) fakeProposals.proposals = structuredClone(opts.proposals)
  const fakeNotes = new FakeNoteApi(opts.notes)
  const assets = new FakeAssets()
  const storedAssets = new Map<string, StoredAsset>([
    [COVER_ASSET.id, COVER_ASSET],
    [BACK_ASSET.id, BACK_ASSET],
  ])
  const store =
    opts.withProposalsApi === false
      ? new SpyStore({ doc, assets: storedAssets })
      : new VaultSpyStore(
          { doc, assets: storedAssets },
          {
            file: opts.boardFile === undefined ? BOARD_FILE : opts.boardFile,
            proposals: fakeProposals.api,
            ...(opts.withNotesApi !== false && { notes: fakeNotes.api }),
          },
        )
  store.holdLoad = opts.holdLoad ?? false
  const measurer = new FakeCardMeasurer()
  const editor = new Editor(host, store, assets, undefined, { measurer, place: opts.withProposalsApi === false ? undefined : 'Studio' })
  const initPromise = editor.init()
  if (!store.holdLoad) {
    await initPromise
    await tick()
  }
  const canvas = canvasOf(editor)
  const obj = (id: string) => canvas.objects.find((o) => idOf(o as never) === id) as FakeObject
  const select = (...ids: string[]) => {
    const objs = ids.map(obj)
    canvas.setActiveObject(objs.length === 1 ? objs[0]! : new ActiveSelection(objs))
    editor.getState()
  }
  const inner = editor as unknown as { history: { current: Scene; canUndo: boolean; canRedo: boolean }; getDoc(): BoardDoc }
  const getDoc = () => inner.getDoc()
  const marks = () => Array.from(host.querySelectorAll<HTMLElement>('.pending-layer [data-proposal][data-n]'))
  const markOf = (proposalId: string, n: number) =>
    host.querySelector<HTMLElement>(`.pending-layer [data-proposal="${proposalId}"][data-n="${n}"]`)
  const flushTimers = () => vi.advanceTimersByTimeAsync(10_000)

  return {
    doc,
    editor,
    store,
    fakeProposals,
    fakeNotes,
    assets,
    measurer,
    canvas,
    obj,
    select,
    inner,
    getDoc,
    marks,
    markOf,
    initPromise,
    flushTimers,
  }
}
