/**
 * Moves the phone's view of a board (V1 to V6, V8, V10): what the fingers' actions do to it, which frame is
 * open, and the short moves between. It holds no board and no page: `MoverHost` gives it both, so it is
 * tested on its own.
 *
 * Whatever moves the view, the board is told at most once a drawn frame.
 */
import type { Viewport } from '../model/types.ts'
import { screenToScene } from '../model/viewport.ts'
import type { Point, Rect, Size } from '../model/viewport.ts'
import type { PhoneInsets } from './contract.ts'
import type { GestureAction } from './gestures.ts'
import { MOVE_MS, between, keptOnScreen, pinched, recentred } from './view.ts'

export interface MoverHost {
  view(): Viewport
  setView(view: Viewport): void
  size(): Size
  bounds(): Rect | null
  wholeView(insets: PhoneInsets): Viewport
  frameView(id: string, insets: PhoneInsets): Viewport | null
  frameBounds(id: string): Rect | null
  frameOrder(): string[]
  /** The room the bars leave, with the whole board shown or a frame open. */
  insets(of: 'whole' | 'frame'): PhoneInsets
  /** The person asked for less motion: every move is made at once. */
  reduced(): boolean
  tapped(at: Point): void
  /** `frame` or `whole` changed. */
  changed(): void
  now(): number
  nextFrame(then: () => void): number
  cancelFrame(id: number): void
}

/** A fitted view moved or zoomed by less than this goes back to it, so a finger that slips changes nothing. */
const SLIP = { pixels: 24, zoom: 1.03 }
/** Zoomed out this near to the whole board is the whole board. */
const NEAR_WHOLE = 1.02

export class BoardMover {
  private readonly host: MoverHost
  /** The open frame, also once the person has zoomed or panned away from it. */
  private open: string | null = null
  /** The view is the whole board or the open frame, as it was fitted. */
  private fitted: { to: 'whole' | 'frame'; view: Viewport } | null = null
  /** Where the view is going: what the next drawn frame shows. */
  private wanted: Viewport
  private move: { from: Viewport; to: Viewport; start: number } | null = null
  private frameId: number | null = null
  /** The view to come back to, while a sheet is open. Until then the board can be moved, and nothing on it opens. */
  private kept: { view: Viewport; size: Size } | null = null
  private gesture = { moved: false, pinched: false, canSwipe: false, swipe: 0, stopped: null as Viewport | null, least: 0, bounds: null as Rect | null, insets: null as PhoneInsets | null }

  constructor(host: MoverHost) {
    this.host = host
    this.wanted = host.view()
  }

  get frame(): string | null {
    return this.open
  }
  /** The whole board is showing, so there is nothing to fit. */
  get whole(): boolean {
    return this.fitted?.to === 'whole'
  }

  feed(actions: readonly GestureAction[]) {
    for (const action of actions) this.act(action)
  }

  private act(a: GestureAction) {
    const { host, gesture: g } = this
    switch (a.type) {
      case 'start': {
        this.flush()
        const stopped = this.move?.to ?? null
        this.move = null
        this.wanted = host.view()
        const insets = host.insets(this.open === null ? 'whole' : 'frame')
        this.gesture = { moved: false, pinched: false, canSwipe: this.fitted?.to === 'frame' && this.kept === null, swipe: 0, stopped, least: host.wholeView(host.insets('whole')).zoom, bounds: host.bounds(), insets }
        break
      }
      case 'pan':
        g.moved = true
        this.set({ ...this.wanted, panX: this.wanted.panX + a.dx, panY: this.wanted.panY + a.dy })
        break
      case 'pinch':
        g.moved = g.pinched = true
        this.set(pinched(this.wanted, a.from, a.to, a.factor, g.least))
        break
      case 'tap':
        if (a.count === 1 && this.kept === null) host.tapped(a.at)
        break
      case 'swipe':
        if (g.canSwipe) g.swipe = a.to === 'next' ? 1 : -1
        break
      case 'end':
        if (this.move) break // a tap began it
        if (!g.moved) {
          if (g.stopped) this.go(g.stopped) // a touch that did nothing lets the move finish
        } else if (g.swipe !== 0) this.step(g.swipe)
        else this.settle()
    }
  }

  /** The fingers left: a fitted view that only slipped goes back, and one zoomed all the way out is the whole board. */
  private settle() {
    if (this.kept) return
    const size = this.host.size()
    const now = this.wanted
    if (this.fitted) {
      const was = this.fitted.view
      const middle = (v: Viewport) => ({ x: (size.width / 2 - v.panX) / v.zoom, y: (size.height / 2 - v.panY) / v.zoom })
      const [a, b] = [middle(now), middle(was)]
      const ratio = Math.max(now.zoom / was.zoom, was.zoom / now.zoom)
      if (ratio < SLIP.zoom && Math.hypot(a.x - b.x, a.y - b.y) * now.zoom < SLIP.pixels) return this.go(was)
    }
    if (this.gesture.pinched && now.zoom <= this.gesture.least * NEAR_WHOLE) return this.showWhole()
    const open = this.open
    // V5: the open frame is the one the view was left on. On none it stays, but not after a move that was stopped part way.
    if (open !== null) {
      const { stopped } = this.gesture
      this.open = [open, ...this.host.frameOrder()].find((id) => this.isOn(id, stopped !== null)) ?? (stopped ? null : open)
    }
    if (this.fitted || this.open !== open) {
      this.fitted = null
      this.host.changed()
    }
  }

  /** The middle of what the bars leave clear is in the frame. `large`: which is also at least half as large as when it is fitted. */
  private isOn(id: string, large: boolean): boolean {
    const insets = this.host.insets('frame')
    const [box, fit, size] = [this.host.frameBounds(id), this.host.frameView(id, insets), this.host.size()]
    if (!box || !fit) return false
    const at = screenToScene(this.wanted, { x: (insets.left + size.width - insets.right) / 2, y: (insets.top + size.height - insets.bottom) / 2 })
    return (!large || this.wanted.zoom >= fit.zoom / 2) && box.left <= at.x && at.x <= box.right && box.top <= at.y && at.y <= box.bottom
  }

  /** V1, V6. `now`: without the move, as a board opens. */
  showWhole(now = false) {
    const view = this.host.wholeView(this.host.insets('whole'))
    this.open = null
    this.fitted = { to: 'whole', view }
    this.go(view, now)
    this.host.changed()
  }

  /** V4: does nothing for a frame that is gone. */
  showFrame(id: string) {
    const view = this.host.frameView(id, this.host.insets('frame'))
    if (!view) return
    this.open = id
    this.fitted = { to: 'frame', view }
    this.go(view)
    this.host.changed()
  }

  /** V4: the next or previous frame in Frame tour's order. At an end the open frame is fitted again. */
  step(by: number) {
    if (this.open === null) return
    const order = this.host.frameOrder()
    this.showFrame(order[order.indexOf(this.open) + by] ?? this.open)
  }

  /** V8: the board changed. The view stays; a frame that went is no longer open. */
  boardChanged() {
    if (this.open !== null && !this.host.frameOrder().includes(this.open)) {
      this.open = null
      this.fitted = null
    }
    this.host.changed()
  }

  /** V10: the screen has another size now. */
  resized(was: Size) {
    const size = this.host.size()
    const fit = this.fitted && !this.kept && this.refit()
    const from = this.move?.to ?? this.wanted
    this.go(fit || recentred(from, was, size), true)
    this.host.changed()
  }

  private refit(): Viewport | null {
    if (!this.fitted) return null
    const view = this.fitted.to === 'whole' ? this.host.wholeView(this.host.insets('whole')) : this.open === null ? null : this.host.frameView(this.open, this.host.insets('frame'))
    if (view) this.fitted.view = view
    return view
  }

  /** A sheet opened: the view there is now is kept for when it closes. */
  hold() {
    this.kept ??= { view: this.move?.to ?? this.wanted, size: this.host.size() }
  }

  /** Shows something while a sheet is open. */
  look(view: Viewport) {
    this.hold()
    this.go(view)
  }

  /** The sheet closed: back to the view that was there. */
  release() {
    const kept = this.kept
    if (!kept) return
    this.kept = null
    const size = this.host.size()
    const turned = size.width !== kept.size.width || size.height !== kept.size.height
    this.go(turned ? (this.refit() ?? recentred(kept.view, kept.size, size)) : kept.view)
  }

  dispose() {
    this.move = null
    if (this.frameId !== null) this.host.cancelFrame(this.frameId)
    this.frameId = null
  }

  private set(view: Viewport) {
    const { bounds, insets } = this.gesture
    this.wanted = insets ? keptOnScreen(view, bounds, this.host.size(), insets) : view
    this.later()
  }

  private go(to: Viewport, now = false) {
    const from = this.host.view()
    const there = from.zoom === to.zoom && from.panX === to.panX && from.panY === to.panY
    this.move = now || there || this.host.reduced() ? null : { from, to, start: this.host.now() }
    this.wanted = this.move ? from : to
    if (this.move) this.later()
    else this.flush()
  }

  private later() {
    this.frameId ??= this.host.nextFrame(() => {
      this.frameId = null
      const move = this.move
      if (move) {
        const part = (this.host.now() - move.start) / MOVE_MS
        this.wanted = between(move.from, move.to, part, this.host.size())
        if (part >= 1) this.move = null
        else this.later()
      }
      this.host.setView(this.wanted)
    })
  }

  /** Shows what is wanted at once, for a tap that asks what is under it or a new size. */
  private flush() {
    if (this.frameId !== null) this.host.cancelFrame(this.frameId)
    this.frameId = null
    if (!this.move) this.host.setView(this.wanted)
  }
}
