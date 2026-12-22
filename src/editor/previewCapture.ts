/**
 * Frame pictures drawn after a save (agent canvas, Slice 6 plan, rule L7; spec rule 33; Spike 0 S4).
 *
 * The editor tells this scheduler each board a save has stored, once the store has it (`stored`), and
 * nothing else: it is never part of a save, never delays or fails one, and touches neither history nor
 * the save state. A little later, while the person is not dragging or typing, it draws the frames whose
 * contents changed since their last picture this session (or that have none yet this session), one
 * after another with the page given a turn between them, and hands each to the store. A picture that
 * cannot be drawn yet (its photos are not ready) or that the store does not take is tried again after
 * the next save. A newer save while it works makes it start again from that board.
 *
 * As a board opens it is also told which saved pictures an earlier version of the drawing code made
 * (`outdated`), and draws those once in the same quiet way, with no save.
 */
import type { FrameRecord, ObjectRecord, Scene } from '../model/types.ts'
import { PAPER_BLEED, cardBleed, numberReach } from './renderFrameBitmap.ts'

export interface PreviewCaptureDeps {
  /** Stores a frame's picture, drawn from the board of revision `revision` ('' when not known). */
  save(frameId: string, blob: Blob, revision: string): Promise<void>
  /** Draws the frame's picture from `scene`; null when it cannot be drawn yet (a photo not ready). */
  render(scene: Scene, frame: FrameRecord): Promise<Blob | null>
  /** True while the person is in the middle of something: a drag, a text edit, photos still decoding. */
  isBusy(): boolean
  /** How long after the last save it starts, and waits again when busy. */
  delayMs?: number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
  /** Gives the page a turn between two frames. */
  yieldToPage?: () => Promise<void>
}

/** The default wait after the last save. */
export const PREVIEW_DELAY_MS = 1500

/**
 * How far from its top-left an object's ink can reach, in scene units, whatever its angle; null when its
 * size is not known from the record alone (it is then counted in every frame, so no change is missed).
 */
function reach(rec: ObjectRecord): number | null {
  if (rec.type !== 'text') {
    if (!rec.sourceWidth || !rec.sourceHeight) return null
    const crop = rec.type === 'image' ? rec.crop : undefined
    return Math.hypot((crop?.width ?? rec.sourceWidth) * Math.abs(rec.scaleX), (crop?.height ?? rec.sourceHeight) * Math.abs(rec.scaleY))
  }
  const height = rec.height ?? rec.drawnHeight ?? rec.minHeight
  if (height === undefined) return null
  // Twice the stored box: a word wider than the box widens it, and the stored height may be a save behind.
  return Math.hypot(2 * rec.width, 2 * height) + Math.max(cardBleed(rec), numberReach(rec), PAPER_BLEED)
}

/** Whether an object may draw anything in the frame's picture: a coarse bound, never missing one that does. */
export function mayReachFrame(rec: ObjectRecord, frame: Pick<FrameRecord, 'left' | 'top' | 'width' | 'height'>): boolean {
  const d = reach(rec)
  if (d === null) return true
  return rec.left + d >= frame.left && rec.left - d <= frame.left + frame.width && rec.top + d >= frame.top && rec.top - d <= frame.top + frame.height
}

/**
 * What a frame's picture is drawn from: its rectangle and, in board order, every object it owns or that
 * may reach it, each record whole. Two boards with the same signature for a frame draw the same picture.
 */
export function frameSignature(scene: Scene, frame: FrameRecord): string {
  // The layout too (rule Y4 of the Slice 8 plan): switching it is a change of the frame even before anything moves.
  const parts: unknown[] = [frame.left, frame.top, frame.width, frame.height, frame.fill, frame.layout]
  for (const rec of scene.objects) if (rec.frameId === frame.id || mayReachFrame(rec, frame)) parts.push(rec)
  return JSON.stringify(parts)
}

interface Job {
  scene(): Scene
  revision: string
  /** The frames to look at; absent: every frame. */
  only?: ReadonlySet<string>
}

const nextTurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

export class PreviewCapture {
  /** Each frame's signature at its last picture the store took this session. */
  private readonly captured = new Map<string, string>()
  private job: Job | null = null
  private timer: unknown = null
  private running = false
  private disposed = false
  private readonly setTimer: (fn: () => void, ms: number) => unknown
  private readonly clearTimer: (handle: unknown) => void

  constructor(private readonly deps: PreviewCaptureDeps) {
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>))
  }

  /** A save stored `scene` as revision `revision`. Only remembers it and sets the timer: it never throws and does no work now. */
  stored(scene: Scene, revision: string): void {
    if (this.disposed) return
    // The server prunes previews of frames absent from a stored board right away, so forget them
    // immediately rather than waiting for the delayed run (otherwise Delete -> Save -> Undo skips re-capture).
    const ids = new Set(scene.frames.map((f) => f.id))
    for (const id of [...this.captured.keys()]) if (!ids.has(id)) this.captured.delete(id)
    this.job = { scene: () => scene, revision }
    this.schedule()
  }

  /**
   * The board opened at revision `revision` with outdated pictures of `frameIds`. `scene` is asked for when
   * they are drawn. Once per opening: what fails waits for the next save, whose job replaces this one.
   */
  outdated(frameIds: readonly string[], scene: () => Scene, revision: string): void {
    if (this.disposed || this.job || frameIds.length === 0) return
    this.job = { scene, revision, only: new Set(frameIds) }
    this.schedule()
  }

  dispose(): void {
    this.disposed = true
    this.job = null
    if (this.timer !== null) this.clearTimer(this.timer)
    this.timer = null
  }

  private schedule(): void {
    if (this.disposed) return
    if (this.timer !== null) this.clearTimer(this.timer)
    this.timer = this.setTimer(() => {
      this.timer = null
      void this.run()
    }, this.deps.delayMs ?? PREVIEW_DELAY_MS)
  }

  /** The frames of `scene` whose picture this session does not show their contents now. */
  private changed(scene: Scene, only?: ReadonlySet<string>): Array<{ frame: FrameRecord; signature: string }> {
    const ids = new Set(scene.frames.map((f) => f.id))
    for (const id of [...this.captured.keys()]) if (!ids.has(id)) this.captured.delete(id)
    return scene.frames.filter((f) => !only || only.has(f.id)).map((frame) => ({ frame, signature: frameSignature(scene, frame) })).filter(({ frame, signature }) => this.captured.get(frame.id) !== signature)
  }

  private async run(): Promise<void> {
    if (this.running || this.disposed) return // the run under way sets the timer again when it ends
    const job = this.job
    if (!job) return
    if (this.deps.isBusy()) return this.schedule()
    this.running = true
    let again = false
    try {
      const scene = job.scene()
      for (const { frame, signature } of this.changed(scene, job.only)) {
        if (this.disposed || this.job !== job) return void (again = true)
        if (this.deps.isBusy()) return void (again = true)
        let blob: Blob | null
        try {
          blob = await this.deps.render(scene, frame)
        } catch {
          blob = null
        }
        if (this.disposed) return
        if (blob) {
          try {
            await this.deps.save(frame.id, blob, job.revision)
            if (!this.disposed && this.job === job) this.captured.set(frame.id, signature)
          } catch {
            /* tried again after the next save */
          }
        }
        await (this.deps.yieldToPage ?? nextTurn)()
      }
    } finally {
      this.running = false
      // Stopped part way, or a newer save came while this ran (its timer found this run under way): again.
      if (!this.disposed && this.job !== null && (again || this.job !== job)) this.schedule()
      else if (this.job === job) this.job = null
    }
  }
}
