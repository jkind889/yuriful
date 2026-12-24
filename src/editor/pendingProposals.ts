/**
 * The open tab's proposals (agent canvas Slice 7, Step 7c: A20 to A27, A36 to A38, T3, T12, T29 to T44).
 * Knows nothing of Fabric: the editor owns one, hands it the board as the tab has it and does what it
 * asks (`PendingHost`), as `frameArrange.ts` holds the arranging.
 *
 * - It asks Yuriful for the board's proposals when told (T30); when answers arrive out of order the last
 *   asked wins, and an ask that fails keeps what the tab had.
 * - It fetches missing pictures, checks video URLs (T39) and reads each note a proposal names that
 *   the tab has not read (T42).
 * - It works out each undecided row's state on the board as the tab has it, and what the layer draws for
 *   the rows still pending, each proposal on its own (T31, T40), with the model's rules (`statusOf`,
 *   `resolveItems`, `acceptRows`); it holds no rule of its own.
 * - It shows nothing new while the board is in the middle of something (T32): the editor says when.
 * - It keeps each decision of the tab until Yuriful has taken it, sends it again at each ask, and drops it
 *   when Yuriful says the row was decided already (T35).
 */
import { isLibraryFontId } from '../model/fontLibrary.ts'
import type { ImportedFonts } from './importedFonts.ts'
import { writeBoardFile } from '../model/boardFile.ts'
import type { BoardState } from '../model/ops.ts'
import { acceptRows, resolvePendingBatch, statusOf } from '../model/proposals/index.ts'
import type { AcceptResult, ItemStatus, ListedProposal, Proposal, PendingResolution, ProposalItem, ResolvedItem, Sizer } from '../model/proposals/index.ts'
import type { StoredAsset } from '../model/types.ts'
import type { NoteApi } from '../persistence/noteApi.ts'
import type { ProposalsApi } from '../persistence/proposalsClient.ts'
import type { ProposalOutcomeEntry, ProposalOutcomesAnswer } from '../persistence/vaultApi.ts'

/** One undecided row of a proposal, as the tab sees it now (T31); `resolved` when the layer has something to draw (T40). */
export interface PendingRow {
  n: number
  status: ItemStatus
  resolved?: ResolvedItem
}

/** A proposal with at least one undecided row (oldest first), and those rows. */
export interface PendingProposal {
  proposal: ListedProposal
  rows: PendingRow[]
}

/** What an Accept or a Reject did: the rows it applied (or rejected), and each asked for that it did not, with why. */
export interface Decided {
  applied: number[]
  notApplied: Array<{ n: number; why: string }>
}

export const NOTHING_DECIDED: Decided = Object.freeze({ applied: [], notApplied: [] }) as Decided
export const NO_PROPOSALS: readonly PendingProposal[] = Object.freeze([])

/** Accept's sentence for a proposed picture whose file is gone or could not be fetched (T39). */
export const IMAGE_GONE = 'The image’s file is gone.'
/** Accept's sentence for rows whose result the loader would refuse (T12). */
export const UNSTORABLE = 'This change cannot be stored on the board.'
const alreadyDecided = (n: number) => `Change ${n} was already decided.`

/** What accepting would do (T33): the model's result when something can be applied, the rows that cannot with why, and whether a row deletes. */
export interface AcceptPlan {
  result: AcceptResult | null
  notApplied: Decided['notApplied']
  deleting: boolean
}

/** What the editor gives the proposals of its board. */
export interface PendingHost {
  fonts?: Pick<ImportedFonts, 'load' | 'ready' | 'refresh' | 'snapshot'>
  api: Omit<ProposalsApi, 'video'> & Partial<Pick<ProposalsApi, 'video'>>
  /** The note routes, to read a note a proposal names that the board does not show (T42). */
  notes: NoteApi | null
  boardFile(): string | null
  /** The board has loaded. */
  ready(): boolean
  /** Nothing is in the middle of happening: no gesture, text edit or crop (T32). */
  quiet(): boolean
  /** The board as the tab has it now, unsaved changes and each text's drawn height included (T19, T31); `key` changes when it does. */
  board(): { key: unknown; board: BoardState }
  sizer: Sizer
  /** A note's words as the tab has them: a string, null when missing, undefined when not known yet. */
  noteWords(file: string): string | null | undefined
  /** An image's file name by its id, to name a picture without a caption (T2). */
  imageFiles(): ReadonlyMap<string, string | null>
  /** An image the tab can draw (decoded). */
  hasImage(id: string): boolean
  /** Decodes and keeps a fetched image (T39). */
  takeImage(asset: StoredAsset): Promise<unknown>
  hasVideo?(id: string): boolean
  takeVideo?(asset: StoredAsset): Promise<unknown>
  /** Keyframes need bytes for copying, but no decoded image on the canvas. */
  hasKeyframe?(id: string): boolean
  takeKeyframe?(asset: StoredAsset): void
  /** What is shown changed: tell listeners and draw the layer again. */
  changed(): void
  /** Only the drawing changed (an image the layer draws has arrived): draw the layer again. */
  redraw(): void
  /** Yuriful will never record an Accept this tab has put on its board: another proposal replaced this one, or it was decided elsewhere. */
  acceptRefused?(id: string, why: 'superseded' | 'decided', acceptId?: number): void
}

/** A decision the tab made and Yuriful has not taken yet (T35). */
interface Kept {
  entry: ProposalOutcomeEntry
  /** Identifies the local Accept batch this entry belongs to, so a delayed refusal never undoes another row's Accept. */
  acceptId?: number
  /** Sent and not answered yet. */
  sending: boolean
  /** Yuriful refused it for good: no longer sent, and dropped at the next answer of a list. */
  dropped: boolean
}

function libraryFontOf(item: ProposalItem): `font-${string}` | null {
  const font = item.kind === 'style' ? item.style.font : item.kind === 'add-text' ? item.font : undefined
  return isLibraryFontId(font) ? font : null
}

/** A note a proposal's row needs for its words or its size. */
function notesOf(item: ProposalItem, board: BoardState): string[] {
  if (item.kind === 'add-text' && item.note !== undefined) return [item.note]
  if (item.kind === 'words' || item.kind === 'delete' || (item.kind === 'style' && item.style.font)) {
    const rec = board.objects.find((o) => o.id === item.item)
    if (rec?.type === 'text' && rec.noteFile !== undefined) return [rec.noteFile]
  }
  return []
}

/** T31, T40: each undecided row's state, and what the pending ones draw. */
function rowsOf({ proposal, statuses, resolved }: PendingResolution): PendingProposal {
  return {
    proposal,
    rows: [...statuses].map(([n, status]) => {
      const r = status.state === 'pending' ? resolved.get(n) : undefined
      return { n, status, ...(r && { resolved: r }) }
    }),
  }
}

export class PendingProposals {
  /** The proposals of the last answer applied, oldest first. */
  private served: ListedProposal[] = []
  /** Where each proposed image is kept in `assets/`, from the last answer (T39). */
  private files = new Map<string, string | null>()
  private videoFiles = new Map<string, string | null>()
  private asked = 0
  private answered = 0
  /** Per proposal id, by row number: what the tab decided and Yuriful has not taken (T35). */
  private readonly kept = new Map<string, Map<number, Kept>>()
  /** Media and notes in flight, so Accept can wait for them (T39, T42). */
  private readonly fetching = new Map<string, Promise<void>>()
  private readonly fetchingVideos = new Map<string, Promise<void>>()
  private readonly reading = new Map<string, Promise<void>>()
  /** Words of notes read here: null for one that could not be read (T42). */
  private readonly read = new Map<string, string | null>()
  /** Per-note generation counter bumped on every live note change so stale reads cannot overwrite fresh state. */
  private readonly noteGen = new Map<string, number>()
  /** Asset ids found missing on disk during the latest live check in `settled()`. */
  private readonly missingAssets = new Set<string>()
  /** True when the latest vault font catalog check failed, so cached entries cannot authorize Accept. */
  private fontCatalogStale = false
  /** Changes to anything but the board: a list answered, a decision, an image or a note in. */
  private version = 0
  private shownKey: unknown[] | null = null
  private shown: readonly PendingProposal[] = NO_PROPOSALS
  private shownJson = '[]'
  private disposed = false

  constructor(private readonly host: PendingHost) {}

  /** The proposals shown: the same array until something changes. */
  proposals(): readonly PendingProposal[] {
    return this.shown
  }

  dispose() {
    this.disposed = true
  }

  /** T35: a decision of this tab that Yuriful has not taken yet is kept here. */
  unsent(): boolean {
    return [...this.kept.values()].some((kept) => [...kept.values()].some((k) => !k.dropped))
  }

  /** T30: the live link said a board's proposals changed; asks when it is this board's. */
  changedFor(boardFile: string) {
    if (boardFile === this.host.boardFile()) void this.ask()
  }

  /** A note file changed, was deleted or was renamed on disk; drop any cached or in-flight copy and re-read it. */
  noteChanged(file: string) {
    if (this.disposed) return
    this.noteGen.set(file, (this.noteGen.get(file) ?? 0) + 1)
    const had = this.read.delete(file)
    const inflight = this.reading.delete(file)
    if (had || inflight) {
      this.version++
      this.readNotes()
      this.refresh()
    }
  }

  /** T30: asks for the board's proposals; the last asked wins, and a failure keeps what the tab had. Resolves once answered. */
  async ask(): Promise<void> {
    const file = this.host.boardFile()
    if (this.disposed || file === null || !this.host.ready()) return
    const seq = ++this.asked
    let answer: ReturnType<ProposalsApi['list']>
    try {
      answer = this.host.api.list(file)
    } catch {
      return
    }
    await answer.then(
      (a) => {
        if (this.disposed || seq <= this.answered || file !== this.host.boardFile() || !a.ok || !Array.isArray(a.proposals)) return
        this.answered = seq
        this.served = a.proposals
        this.files = new Map(Array.isArray(a.images) ? a.images : [])
        this.videoFiles = new Map(Array.isArray(a.videos) ? a.videos : [])
        this.missingAssets.clear()
        this.forgetTaken()
        this.version++
        this.fetchImages()
        this.fetchVideos()
        this.fetchFonts()
        this.readNotes()
        this.refresh()
        this.resend(file)
      },
      () => {
        /* T30: an ask that fails keeps what the tab had */
      },
    )
  }

  /**
   * Shows the rows as they are now, unless the board is in the middle of something (T32): then what was
   * shown stays until the editor calls again when it ends. Called by the editor whenever the board may have
   * changed.
   */
  refresh() {
    if (this.disposed || !this.host.ready() || !this.host.quiet()) return
    const { key: boardKey, board } = this.host.board()
    const proposals = this.served.map((p) => this.effective(p)).filter((p) => p.items.some((i) => !i.outcome))
    const needed = [...new Set(proposals.flatMap((p) => p.items.filter((i) => !i.outcome).flatMap((i) => notesOf(i, board))))].sort()
    const words = needed.map((f) => this.wordsOf(f))
    const key = [boardKey, this.version, ...words]
    if (this.shownKey && key.length === this.shownKey.length && key.every((k, i) => k === this.shownKey![i])) return
    this.shownKey = key
    this.show(this.resolved(proposals, board).map(rowsOf))
  }

  /** The proposals worked out together on the board, each clear of what the ones before it add (`resolvePendingBatch`). */
  private resolved(proposals: readonly Proposal[], board: BoardState): PendingResolution[] {
    // T42: a proposal is drawn once the words of every note its rows need are there.
    const ready = proposals.filter((p) => !p.items.some((i) => !i.outcome && notesOf(i, board).some((f) => this.wordsOf(f) === undefined)))
    return resolvePendingBatch(board, ready, this.host.sizer, {
      noteWords: this.noteWords, imageFiles: this.host.imageFiles(),
      failed: (e) => console.error('Yuriful could not draw a proposal:', e),
    }).proposals
  }

  /**
   * T38: rows the tab has just decided leave at once, and the rows left of that proposal are worked out again
   * at once on the board as it is now (their states, fall-back sentences and drawing), even in the middle of
   * something (T32: "your own Accept and Reject are shown at once"). Other proposals wait for the moment to end.
   * A proposal still waiting for a note's words only loses the decided rows.
   */
  private reworkShown(id: string, ns: readonly number[]) {
    const served = this.served.find((x) => x.id === id)
    if (!served || !this.host.ready() || !this.shown.some((x) => x.proposal.id === id)) return this.dropShown(id, ns)
    const p = this.effective(served)
    const { board } = this.host.board()
    const undecided = p.items.filter((i) => !i.outcome)
    if (undecided.some((i) => notesOf(i, board).some((f) => this.wordsOf(f) === undefined))) return this.dropShown(id, ns)
    const now = undecided.length === 0 ? undefined : this.resolved(this.served.map((x) => this.effective(x)), board).find((x) => x.proposal.id === id)
    this.show(this.shown.flatMap((x) => (x.proposal.id !== id ? [x] : now ? [rowsOf(now)] : [])))
  }

  /** Takes the rows `ns` of `id` out of what is shown, and nothing else. */
  private dropShown(id: string, ns: readonly number[]) {
    const gone = new Set(ns)
    const next = this.shown.flatMap((p) => {
      if (p.proposal.id !== id) return [p]
      const rows = p.rows.filter((r) => !gone.has(r.n))
      return rows.length === 0 ? [] : [{ ...p, rows }]
    })
    this.show(next)
  }

  private show(next: PendingProposal[]) {
    const json = JSON.stringify(next)
    if (json === this.shownJson) return
    this.shownJson = json
    this.shown = next.length === 0 ? NO_PROPOSALS : next
    this.host.changed()
  }

  /** A proposal with the outcomes the tab keeps laid on it (T35), so a `#name` accepted here is seen as accepted. */
  private effective(p: ListedProposal): ListedProposal {
    const kept = this.kept.get(p.id)
    if (!kept || kept.size === 0) return p
    return {
      ...p,
      items: p.items.map((item) => {
        const k = kept.get(item.n)
        if (!k || item.outcome) return item
        return { ...item, outcome: { state: k.entry.state, at: 0, ...(k.entry.made !== undefined && { made: k.entry.made }) } }
      }),
    }
  }

  private wordsOf(file: string): string | null | undefined {
    const known = this.host.noteWords(file)
    if (known !== undefined) return known
    return this.read.has(file) ? this.read.get(file)! : undefined
  }

  private noteWords = (file: string): string | null => this.wordsOf(file) ?? null


  // ---- fonts, images and notes the proposals need ------------------------------------------------

  /** Resolve the preview with the actual face, including fonts imported by another tab. */
  private fetchFonts() {
    const fonts = this.host.fonts
    if (!fonts) return
    const ids = new Set<`font-${string}`>()
    for (const p of this.served) for (const item of p.items) {
      if (item.outcome) continue
      const id = libraryFontOf(item)
      if (id && !fonts.ready(id)) ids.add(id)
    }
    if (!ids.size) return
    if ([...ids].some(id => !fonts.snapshot().some(entry => entry.id === id))) void fonts.refresh().catch(() => {})
    void Promise.allSettled([...ids].map(id => fonts.load(id))).then(() => {
      this.version++
      this.refresh()
    })
  }

  /** T39: fetches each proposed image the tab does not have yet. */
  private fetchImages() {
    // A still used as a poster or a picture must be decoded even if it is also a keyframe.
    const visible = new Set<string>()
    const keyframes = new Set<string>()
    for (const p of this.served) for (const item of p.items) {
      if (item.kind === 'add-image') visible.add(item.asset)
      if (item.kind === 'add-video') {
        visible.add(item.posterAsset)
        for (const id of item.keyframeAssets ?? []) keyframes.add(id)
      }
    }
    for (const [id, file] of this.files) {
      if (file === null || this.host.hasImage(id) || this.fetching.has(id)) continue
      const keyframe = keyframes.has(id) && !visible.has(id)
      if (keyframe && this.host.hasKeyframe?.(id)) continue
      let took = false
      const job = (async () => {
        try {
          const asset = await this.host.api.image(id, file)
          if (asset && !this.disposed) {
            if (keyframe && this.host.takeKeyframe) return this.host.takeKeyframe(asset)
            await this.host.takeImage(asset)
            took = true
          }
        } catch {
          /* drawn as an empty outline; Accept answers it as not applied */
        }
      })().then(() => {
        this.fetching.delete(id)
        if (this.disposed || keyframe) return
        this.version++
        this.refresh()
        // T39: the rows do not change when a picture arrives, but its faded picture is drawn now.
        if (took) this.host.redraw()
      })
      this.fetching.set(id, job)
    }
  }

  private fetchVideos() {
    for (const [id, file] of this.videoFiles) {
      if (file === null || this.host.hasVideo?.(id) || this.fetchingVideos.has(id)) continue
      const job = (async () => {
        try {
          const asset = await this.host.api.video?.(id, file)
          if (asset && !this.disposed) await this.host.takeVideo?.(asset)
        } catch {
          // Accept will report the unavailable file. The poster can still be drawn.
        }
      })().finally(() => this.fetchingVideos.delete(id))
      this.fetchingVideos.set(id, job)
    }
  }

  /** T42: reads each note a proposal names that the tab has not read. */
  private readNotes() {
    const api = this.host.notes
    if (!api) return
    const { board } = this.host.board()
    for (const p of this.served) {
      for (const item of p.items) {
        if (item.outcome) continue
        for (const file of notesOf(item, board)) {
          if (this.host.noteWords(file) !== undefined || this.read.has(file) || this.reading.has(file)) continue
          const gen = this.noteGen.get(file) ?? 0
          const job = (async () => {
            let words: string | null
            try {
              const answer = await api.read(file)
              words = answer.ok ? answer.content : null
            } catch {
              words = null
            }
            if (!this.disposed && (this.noteGen.get(file) ?? 0) === gen) this.read.set(file, words)
          })().then(() => {
            if (this.reading.get(file) === job) this.reading.delete(file)
            if (this.disposed) return
            this.version++
            this.refresh()
          })
          this.reading.set(file, job)
        }
      }
    }
  }

  private fontAvailable(id: `font-${string}`): boolean {
    const fonts = this.host.fonts
    return !!fonts && !this.fontCatalogStale && fonts.ready(id) && fonts.snapshot().some(entry => entry.id === id)
  }

  /** T39, T42: waits for the fonts, media and notes the proposal `id` needs, rechecking live files. */
  async settled(id: string): Promise<void> {
    const p = this.served.find((x) => x.id === id)
    if (!p) return
    const { board } = this.host.board()
    const fonts = this.host.fonts
    const fontIds = new Set<`font-${string}`>()
    const noteFiles = new Set<string>()
    const jobs: Array<Promise<void>> = []
    for (const item of p.items) {
      if (item.outcome) continue
      const font = libraryFontOf(item)
      if (font) fontIds.add(font)
      if (item.kind === 'add-image') {
        const job = this.fetching.get(item.asset)
        if (job) jobs.push(job)
      }
      if (item.kind === 'add-video') {
        const video = this.fetchingVideos.get(item.asset)
        const vFile = this.videoFiles.get(item.asset)
        const probeVideo = this.host.api.video
        if (vFile === null) {
          this.missingAssets.add(item.asset)
          if (video) jobs.push(video)
        } else if (vFile !== undefined && probeVideo) {
          // Always re-verify the original video file on disk after any in-flight initial probe so a held 200 cannot mask a deletion.
          jobs.push((async () => {
            if (video) await video
            if (this.disposed) return
            try {
              const found = await probeVideo(item.asset, vFile)
              if (this.disposed) return
              if (found) {
                this.missingAssets.delete(item.asset)
                if (!this.host.hasVideo?.(item.asset)) await this.host.takeVideo?.(found)
              } else {
                this.missingAssets.add(item.asset)
              }
            } catch {
              if (!this.disposed) this.missingAssets.add(item.asset)
            }
          })())
        } else if (video) {
          jobs.push(video)
        }
        for (const asset of [item.posterAsset, ...(item.keyframeAssets ?? [])]) {
          const job = this.fetching.get(asset)
          const aFile = this.files.get(asset)
          if (aFile === null) {
            this.missingAssets.add(asset)
            if (job) jobs.push(job)
          } else if (aFile !== undefined && this.host.api.exists) {
            // Re-verify poster and optional keyframes on disk after any in-flight fetch so a deleted still is never recreated from cache.
            const exists = this.host.api.exists
            jobs.push((async () => {
              if (job) await job
              if (this.disposed) return
              try {
                const ok = await exists(aFile)
                if (this.disposed) return
                if (ok) this.missingAssets.delete(asset)
                else this.missingAssets.add(asset)
              } catch {
                if (!this.disposed) this.missingAssets.add(asset)
              }
            })())
          } else if (job) {
            jobs.push(job)
          }
        }
      }
      for (const file of notesOf(item, board)) noteFiles.add(file)
    }
    if (fontIds.size > 0 && fonts) {
      jobs.push((async () => {
        try {
          await fonts.refresh()
          this.fontCatalogStale = false
        } catch {
          this.fontCatalogStale = true
          return
        }
        if (this.disposed) return
        const present = new Set(fonts.snapshot().map(entry => entry.id))
        await Promise.all([...fontIds].filter(fid => present.has(fid)).map(fid => fonts.load(fid).catch(() => {})))
      })())
    }
    const api = this.host.notes
    if (api && noteFiles.size > 0) {
      for (const file of noteFiles) {
        if (this.host.noteWords(file) !== undefined) continue
        // Always perform a fresh read that starts after any prior live noteChanged event.
        const freshRead = async () => {
          for (let attempt = 0; attempt < 4 && !this.disposed; attempt++) {
            const gen = this.noteGen.get(file) ?? 0
            let words: string | null
            try {
              const answer = await api.read(file)
              words = answer.ok ? answer.content : null
            } catch {
              words = null
            }
            if (this.disposed) return
            if ((this.noteGen.get(file) ?? 0) === gen) {
              this.read.set(file, words)
              return
            }
          }
        }
        const job = freshRead().finally(() => {
          if (this.reading.get(file) === job) this.reading.delete(file)
        })
        this.reading.set(file, job)
        jobs.push(job)
      }
    }
    if (jobs.length > 0) {
      await Promise.all(jobs)
      if (!this.disposed) {
        this.version++
        this.refresh()
      }
    }
  }

  // ---- deciding ----------------------------------------------------------------------------------

  /** The rows of `id` asked for (all undecided when none are named) that can be decided, and those that cannot. */
  private asked_(p: Proposal, rows: readonly number[] | undefined): { open: ProposalItem[]; notApplied: Decided['notApplied'] } {
    const notApplied: Decided['notApplied'] = []
    const open: ProposalItem[] = []
    const ns = rows ?? p.items.filter((i) => !i.outcome).map((i) => i.n)
    for (const n of [...new Set(ns)].sort((a, b) => a - b)) {
      const item = p.items.find((i) => i.n === n)
      if (!item) notApplied.push({ n, why: `The proposal has no change ${n}.` })
      else if (item.outcome) notApplied.push({ n, why: alreadyDecided(n) })
      else open.push(item)
    }
    return { open, notApplied }
  }

  /**
   * T33, T12, T39: what accepting `rows` of `id` (all undecided when none are named) gives on `board`: the rows
   * still pending go to `acceptRows`; the others are answered as not applied with their sentence. Null `result`
   * when nothing can be applied.
   */
  planAccept(id: string, rows: readonly number[] | undefined, board: BoardState, newId: () => string): AcceptPlan {
    const served = this.served.find((x) => x.id === id)
    if (!served) return { result: null, notApplied: [], deleting: false }
    const p = this.effective(served)
    const { open, notApplied } = this.asked_(p, rows)
    const imageFiles = this.host.imageFiles()
    const wanted: number[] = []
    // Check dependencies too: accepting another row must never pull in an out-of-date or unavailable addition.
    const statuses = new Map<number, ItemStatus>()
    const unavailable = new Map<number, string>()
    for (const item of p.items) {
      if (item.outcome) continue
      const st = statusOf(item, p, board, this.noteWords, imageFiles)
      statuses.set(item.n, st)
      if (st.state === 'out-of-date') {
        unavailable.set(item.n, st.why)
        continue
      }
      const font = libraryFontOf(item)
      if (font && !this.fontAvailable(font)) unavailable.set(item.n, 'The proposed font is unavailable.')
      if (item.kind === 'add-image' && !this.host.hasImage(item.asset)) unavailable.set(item.n, IMAGE_GONE)
      if (item.kind === 'add-video') {
        // A later list or live HEAD check can report a deletion even while the old URL or poster bytes are cached.
        const missing = this.videoFiles.get(item.asset) === null || this.files.get(item.posterAsset) === null ||
          this.missingAssets.has(item.asset) || this.missingAssets.has(item.posterAsset)
        if (missing || this.host.hasVideo?.(item.asset) === false || !this.host.hasImage(item.posterAsset)) {
          unavailable.set(item.n, 'The video’s file is gone.')
        }
      }
    }
    for (const item of open) {
      const status = statuses.get(item.n) ?? statusOf(item, p, board, this.noteWords, imageFiles)
      if (status.state === 'out-of-date') notApplied.push({ n: item.n, why: status.why })
      else if (status.state !== 'pending') notApplied.push({ n: item.n, why: alreadyDecided(item.n) })
      else if (unavailable.has(item.n)) notApplied.push({ n: item.n, why: unavailable.get(item.n)! })
      else wanted.push(item.n)
    }
    if (wanted.length === 0) return { result: null, notApplied: sorted(notApplied), deleting: false }
    // Treat an unavailable addition as absent for this plan only, so its dependants fall back (A9, A26).
    const items = p.items.map((item): ProposalItem => {
      if (unavailable.has(item.n)) return { ...item, outcome: { state: 'rejected', at: 0 } }
      // Optional stills must not leave the saved board referring to a missing file or resurrect a deleted still.
      if (item.outcome || item.kind !== 'add-video' || !item.keyframeAssets) return item
      const { keyframeAssets, ...clip } = item
      const kept = keyframeAssets.filter(id =>
        this.files.get(id) !== null && !this.missingAssets.has(id) &&
        (!this.host.hasKeyframe || this.host.hasImage(id) || this.host.hasKeyframe(id)))
      return kept.length ? { ...clip, keyframeAssets: kept } : clip
    })
    const usable = { ...p, items }
    const result = acceptRows(board, usable, wanted, this.host.sizer, newId, this.noteWords)
    if (result.applied.length > 0 && writeBoardFile(result.board, { id: 'check', savedBy: '' }) === null) {
      // T12: a result the loader would refuse is reported and not committed.
      return { result: null, notApplied: sorted([...notApplied, ...result.notApplied, ...result.applied.map((n) => ({ n, why: UNSTORABLE }))]), deleting: false }
    }
    const deleting = result.applied.some((n) => p.items.find((i) => i.n === n)?.kind === 'delete')
    return { result: result.applied.length > 0 ? result : null, notApplied: sorted([...notApplied, ...result.notApplied]), deleting }
  }

  /** T34: the rows of `id` asked for that can be rejected (out of date or not), and those that cannot. */
  planReject(id: string, rows: readonly number[] | undefined): Decided {
    const served = this.served.find((x) => x.id === id)
    if (!served) return NOTHING_DECIDED
    const { open, notApplied } = this.asked_(this.effective(served), rows)
    return { applied: open.map((i) => i.n), notApplied }
  }

  /** T33, T34, T35: the tab decided `entries` of `id`: they leave at once, are kept until Yuriful takes them, and are sent. */
  decided(id: string, entries: readonly ProposalOutcomeEntry[], acceptId?: number) {
    if (entries.length === 0) return
    let kept = this.kept.get(id)
    if (!kept) this.kept.set(id, (kept = new Map()))
    for (const entry of entries) kept.set(entry.n, { entry: { ...entry }, ...(acceptId !== undefined && { acceptId }), sending: false, dropped: false })
    this.version++
    this.reworkShown(id, entries.map((e) => e.n))
    this.refresh()
    const file = this.host.boardFile()
    if (file !== null) this.send(file, id)
  }

  /** D3 of the phone view: Yuriful took `entries` of `id` with the board that applies them. They leave at once, and nothing is sent. */
  taken(id: string, entries: readonly ProposalOutcomeEntry[]) {
    const byN = new Map(entries.map((e) => [e.n, e]))
    this.served = this.served.map((p) => (p.id !== id ? p : {
      ...p,
      items: p.items.map((item) => {
        const e = byN.get(item.n)
        return e && !item.outcome ? { ...item, outcome: { state: e.state, at: 0, ...(e.made !== undefined && { made: e.made }) } } : item
      }),
    }))
    this.answered = this.asked // a list asked for before this may still show them waiting
    this.version++
    this.reworkShown(id, entries.map((e) => e.n))
    this.refresh()
    void this.ask()
  }

  /** Sends what is kept of `id` and not on its way already. */
  private send(file: string, id: string) {
    const kept = this.kept.get(id)
    if (!kept) return
    const batch = [...kept.values()].filter((k) => !k.sending && !k.dropped).sort((a, b) => a.entry.n - b.entry.n)
    if (batch.length === 0) return
    for (const k of batch) k.sending = true
    let answer: Promise<ProposalOutcomesAnswer>
    try {
      answer = this.host.api.decide(file, id, batch.map((k) => ({ ...k.entry })))
    } catch (e) {
      answer = Promise.reject(e)
    }
    answer.then(
      (a) => {
        for (const k of batch) k.sending = false
        if (this.disposed) return
        if (a.ok) {
          for (const k of batch) if (kept.get(k.entry.n) === k) kept.delete(k.entry.n)
          void this.ask() // T30: after each decision of its own is answered
        } else if (a.error === 'busy' || a.error === 'cannot-write') {
          /* T35: kept, and sent again at the next ask */
        } else {
          // T35: Yuriful will not take these (decided elsewhere, or the proposal is gone): what it lists shows.
          for (const k of batch) k.dropped = true
          void this.ask()
          const accepted = batch.filter((k) => k.entry.state === 'accepted')
          if (accepted.length === 0) return
          const groups = new Map<number | undefined, ProposalOutcomeEntry[]>()
          for (const k of accepted) {
            const list = groups.get(k.acceptId) ?? []
            list.push(k.entry)
            groups.set(k.acceptId, list)
          }
          if (a.error === 'superseded') {
            for (const acceptId of groups.keys()) this.host.acceptRefused?.(id, 'superseded', acceptId)
          } else if (a.error === 'invalid-outcomes') {
            void this.checkRefused(file, id, groups)
          }
        }
      },
      () => {
        for (const k of batch) k.sending = false
        /* T35: Yuriful could not be reached: kept, and sent again at the next ask */
      },
    )
  }

  /** Whether an Accept refused as decided is this tab's own, taken before with its answer lost, or somebody else's decision. */
  private async checkRefused(file: string, id: string, groups: ReadonlyMap<number | undefined, readonly ProposalOutcomeEntry[]>) {
    const now = await this.host.api.find?.(file, id).catch(() => undefined)
    if (this.disposed || !now) return
    const why: 'superseded' | 'decided' = now.supersededBy !== undefined ? 'superseded' : 'decided'
    for (const [acceptId, accepted] of groups) {
      const own = why === 'decided' && accepted.every((e) => {
        const outcome = now.items.find((i) => i.n === e.n)?.outcome
        return outcome?.state === 'accepted' && outcome.made === e.made
      })
      if (!own) this.host.acceptRefused?.(id, why, acceptId)
    }
  }

  /**
   * Asks the folder about `id` right before the tab accepts it, so that a proposal replaced or decided a moment
   * ago is not put on the board first. Null to go on, also when Yuriful cannot be reached: then the decision is
   * kept and sent later, as ever.
   */
  async goneBeforeAccept(id: string, rows?: readonly number[]): Promise<'superseded' | 'decided' | null> {
    const file = this.host.boardFile()
    if (file === null || !this.host.api.find) return null
    const now = await this.host.api.find(file, id).catch(() => undefined)
    if (this.disposed || !now) return null
    if (now.supersededBy !== undefined) {
      await this.ask()
      return 'superseded'
    }
    const decidedHere = this.kept.get(id)
    const asked = now.items.filter((i) => (rows === undefined || rows.includes(i.n)) && !decidedHere?.has(i.n))
    if (!asked.some((i) => i.outcome)) return null
    await this.ask()
    return asked.every((i) => i.outcome) ? 'decided' : null
  }

  /** At each answer of a list: forgets kept decisions Yuriful shows taken, and those it refused (T35). */
  private forgetTaken() {
    for (const [id, kept] of this.kept) {
      const p = this.served.find((x) => x.id === id)
      for (const [n, k] of kept) {
        if (k.sending) continue
        if (k.dropped) {
          kept.delete(n)
          continue
        }
        const item = p?.items.find((i) => i.n === n)
        // A local Accept whose proposal left the active list (for instance after supersession while its answer was lost)
        // must stay until `resend()` hears the server's definitive answer and rolls back if refused.
        if (k.entry.state === 'accepted') {
          if (item?.outcome?.state === 'accepted' && item.outcome.made === k.entry.made) kept.delete(n)
        } else if (!p || !item || item.outcome) {
          kept.delete(n)
        }
      }
      if (kept.size === 0) this.kept.delete(id)
    }
  }

  /** T35: what is kept is sent again each time the tab asks. */
  private resend(file: string) {
    for (const id of [...this.kept.keys()]) this.send(file, id)
  }
}

const sorted = (list: Decided['notApplied']) => [...list].sort((a, b) => a.n - b.n)
