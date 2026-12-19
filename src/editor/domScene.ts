import { ActiveSelection } from 'fabric'
import type { FabricImage, FabricObject, Transform } from 'fabric'
import { roundPositive } from '../model/doc.ts'
import type { FrameRecord, ImageRecord, ObjectRecord, Scene, TextRecord } from '../model/types.ts'
import type { Size } from '../model/viewport.ts'
import type { VideoDecoderPool } from './videoPool.ts'
import type { AssetSource } from './assets.ts'
import type { FrameCanvas } from './FrameCanvas.ts'
import { SceneLayer, effectiveCardWidth, isDrawn, liveCardWidth, minCardWidth, paperWidth, renderCardBody } from './sceneLayer.ts'
import { innerText, paperPad } from '../model/paper.ts'
import type { CardMeasurer, LayoutWrap } from './sceneLayer.ts'
import { canAnimate, stillFrame } from './stillImage.ts'
import { FIX_HEIGHT_ACTION, ProxyRect, absoluteScaleOf, frameFillOf, frameNameOf, idOf, imageCropOf, imageDataOf, isFrame, isTile, ownerOf, setTextData, textDataOf, toRecord, videoDataOf } from './objects.ts'
import type { TextData } from './objects.ts'

/** Which point of a text's box stays where it is when its width changes: its alignment edge. */
export type WidthAnchor = 'left' | 'center' | 'right'

/** How `syncCard` brings a text proxy to its card's size. */
export interface CardSync {
  /**
   * The text or its formatting changed: a wrap width narrower than its widest word (grapheme, on
   * a drawn box) widens to it, keeping this edge of the box where it is, as a text box does.
   */
  widen?: WidthAnchor
  /**
   * This point of the box (Fabric origins) stays where it is while the height changes: a side
   * handle's anchor, which Fabric keeps fixed while a text box re-wraps inside `changeWidth`.
   */
  hold?: { x: Transform['originX']; y: Transform['originY'] }
  /**
   * Leave the stored wrap width alone even when the card is drawn wider than it (a late font
   * load, or Fit: Fabric never lays a text box out again then, so its record keeps the width it had).
   */
  keepWidth?: boolean
  /**
   * The proxy has just been built from a record: its wrap width becomes the width Fabric builds
   * such a box at (`effectiveCardWidth`, which counts the plain-sans layout of a click-created
   * box). Without it only the live floor counts (`liveCardWidth`: the text as formatted).
   */
  build?: boolean
}

export interface DomSceneOptions {
  videoPool?: VideoDecoderPool
  measurer?: CardMeasurer
  /** A pointer gesture is unsettled: late font loads wait for it (they never change a gesture). */
  gestureActive: () => boolean
  onTextShown?: (rec: TextRecord) => void
  /** The cards were laid out again and the proxies follow them (a late font load, an item that re-sized by itself). */
  cardsLaidOut?: () => void
  /**
   * Whether a text belongs to a frame that keeps its cards arranged (rule L5 of the Slice 8 plan): its
   * card then wraps as a drawn box does. Asked whenever a card is drawn; nothing is stored for it.
   */
  inLayout?: (obj: FabricObject) => boolean
  /** Called once an animated image's first-frame still is ready so hover/selection playback controls can appear. */
  onAnimatedReady?: () => void
}

/** One lifted item's SVG drop-shadow filter and the primitives `syncLifted` sets. */
interface LiftFilter {
  filter: SVGElement
  blur: SVGElement
  offset: SVGElement
  flood: SVGElement
}

/** Lift filter ids are unique in the document, whichever editor made them. */
let liftSeq = 0

/**
 * What draws the board (plan Sections 4, 6 and 9): the scene layer under a transparent
 * Fabric canvas whose objects are proxies (`objects.ts` `createProxy`). Fabric stays the source
 * of truth for where things are; the layer only follows it.
 *
 *  - Every Fabric render (`before:render`, on the main context) brings the layer up to date in the
 *    same animation frame as the canvas chrome: what each item shows (only items whose data
 *    object changed, or the whole scene when objects were added, removed or reordered), the
 *    viewport, then each item's matrix from its proxy's `calcTransformMatrix()` and untransformed
 *    size (standalone or inside a multi-selection), then culling.
 *  - A text proxy's width and height come from the layer: its effective width and measured
 *    height (`syncCard`), at the flush points the editor calls synchronously and whenever a text
 *    proxy is added to the canvas. Its wrap width holds the effective width once it has been
 *    laid out (a stored width narrower than the widest word widens, the left edge kept, as the
 *    Fabric text box of the earlier renderer did), so a save writes that width.
 *  - A late font load lays the cards out again and re-sizes the proxies, both only once no
 *    gesture is unsettled; it never touches ownership, history or the save state.
 */
export class DomScene {
  readonly layer: SceneLayer
  /** Per id, what the layer was last given: a data object (texts, images) or a frame's size. */
  private readonly shown = new Map<string, unknown>()
  /** Per id, the matrix and size an item was last placed with. */
  private readonly placed = new Map<string, string>()
  private order: string | null = null
  private view = ''
  private readonly moving = new Set<string>()
  private fontsPending = false
  /** Something was placed or re-sized since the last cull. */
  private cullPending = false
  private mounted = false
  private disposed = false
  /** Stills of images that can animate, by asset id (null: none, or still being made). */
  private readonly stills = new Map<string, string | null>()
  /** Animated image item ids currently playing instead of frozen on frame 1. */
  private readonly playingAnimated = new Set<string>()
  private readonly urls: string[] = []
  private readonly cleanups: Array<() => void> = []
  /** A hidden card for measuring a text that is not on the board (see `measureRecord`), made when first needed. */
  private probe: HTMLElement | null = null
  /** Drag lift: the hidden SVG's definitions and each lifted item's filter (see `syncLifted`). */
  private liftDefs: SVGDefsElement | null = null
  private readonly liftFilters = new Map<string, LiftFilter>()
  /** The widest word of a text in plain sans at a size (`builtCardBound`), by size and text. */
  private readonly plainWords = new Map<string, number>()
  /** Per text id, whether its proxy was last sized from a card drawn in an arranged frame (rule L5; see `syncLayoutWrap`). */
  private readonly sizedInLayout = new Map<string, boolean>()
  /** Per text id, whether it belonged to a frame when last synced (keeps dark-table default ink in sync on drag). */
  private readonly framed = new Map<string, boolean>()

  constructor(
    private readonly canvas: FrameCanvas,
    private readonly host: HTMLElement,
    private readonly assets: AssetSource,
    private readonly opts: DomSceneOptions,
  ) {
    // The layer does not follow font loads by itself: they wait for a gesture to settle (see `onFontsLoaded`).
    // Cards are drawn at the live width: a proxy's record holds the width it was built with (see `CardSync.build`).
    this.layer = new SceneLayer({
      getImage: (id) => assets.get(id),
      videoPool: opts.videoPool,
      videoUrl: (id) => assets.videoUrl(id),
      getStill: (id) => this.still(id),
      isImagePlaying: (id) => this.playingAnimated.has(id),
      animatedBadge: (assetId) => `▶ ${this.animatedLabel(assetId)}`,
      measurer: opts.measurer,
      followFonts: false,
      cardWidth: liveCardWidth,
      onItemResized: (id) => this.onItemResized(id),
    })
    // The canvas, transparent, lies over the layer, so handles, frame outlines and labels are
    // drawn crisp over every item. The host keeps both stacked inside it, under the overlays.
    host.style.isolation = 'isolate'
    canvas.wrapperEl.style.zIndex = '2'
    canvas.on('before:render', ({ ctx }) => {
      if (ctx === canvas.getContext()) this.render()
    })
    // A side handle changes a text's wrap width: the card wraps again and the proxy takes its
    // height, keeping the handle's anchor where Fabric keeps it (flush point 5). The bottom handle
    // fixes its height instead (Fabric has already held it to the least height a line needs): the
    // card is that tall, its top edge staying put, and its words do not move.
    canvas.on('object:resizing', ({ transform }) => {
      const target = transform.target
      const td = textDataOf(target)
      if (!td) return
      if (transform.action === FIX_HEIGHT_ACTION) setTextData(target, { ...td, height: roundPositive(target.height) })
      else setTextData(target, { ...td, width: target.width })
      this.syncCard(target, { hold: { x: transform.originX, y: transform.originY } })
    })
    // Whatever adds a text proxy (a rebuild, Make caption, ...), it is sized from its card before
    // anything selects it, decides its owner or commits.
    canvas.on('object:added', ({ target }) => {
      if (textDataOf(target)) this.syncCard(target, { build: true })
    })
  }

  /**
   * Puts the layer under the canvas once the app's stylesheet applies (a card measured without
   * it would be measured in the wrong font and line height): at once when it does, or when the
   * page has finished loading.
   */
  mount() {
    const attach = () => {
      if (this.disposed || this.mounted) return
      this.layer.mount(this.host)
      this.mounted = true
      // After the layer's own listener, which lays every card out again first.
      document.fonts?.addEventListener('loadingdone', this.onFontsLoaded)
      this.cleanups.push(() => document.fonts?.removeEventListener('loadingdone', this.onFontsLoaded))
      // The layer laid every card out again on mounting: the board's first real layout.
      this.typographyChanged({})
    }
    this.layer.mount(this.host)
    const styled = getComputedStyle(this.layer.root).position === 'absolute'
    this.layer.unmount()
    if (styled || document.readyState === 'complete') {
      attach()
      return
    }
    window.addEventListener('load', attach, { once: true })
    this.cleanups.push(() => window.removeEventListener('load', attach))
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    for (const c of this.cleanups.splice(0)) c()
    this.layer.dispose()
    this.probe?.parentElement?.remove()
    this.probe = null
    for (const url of this.urls.splice(0)) URL.revokeObjectURL(url)
    this.stills.clear()
    this.playingAnimated.clear()
    this.host.style.isolation = ''
  }

  /**
   * The height a save stores for a text that grows with its words (rule Z1 of the Slice 4 plan): its
   * card as the layer draws it now (`SceneLayer.drawnHeightOf`). Null until the layer is laid out
   * with the app's stylesheet, and while a font load waits to lay the cards out again.
   */
  drawnHeightOf(rec: TextRecord): number | null {
    if (this.disposed || !this.mounted || this.fontsPending) return null
    return this.layer.drawnHeightOf(rec)
  }

  // ---- the editor's flush points ----------------------------------------------------------------

  /**
   * After the canvas was rebuilt from records (load, undo, redo, a cancelled gesture): the whole
   * scene, and every text proxy sized from its card, before a selection is formed (flush point 1).
   */
  rebuild() {
    if (this.disposed) return
    const objs = this.canvas.getObjects()
    this.order = null
    this.syncContent(objs)
    for (const o of objs) if (textDataOf(o)) this.sizeFromLayer(o, true, true)
    this.placeAll(objs)
  }

  /**
   * Lays a text's card out from its data now and sizes the proxy from it: the effective width and
   * the measured height (see `CardSync` for which point stays put and whether the wrap width
   * holds the effective width).
   */
  syncCard(obj: FabricObject, sync: CardSync = {}) {
    const id = idOf(obj)
    let td = textDataOf(obj)
    if (this.disposed || !id || !td) return
    if (!this.layer.elementOf(id)) this.syncContent(this.canvas.getObjects())
    if (!this.layer.elementOf(id)) return
    const { widen } = sync
    const origin = sync.hold ?? (widen ? { x: widen, y: 'top' as const } : undefined)
    const anchor = origin ? obj.translateToOriginPoint(obj.getCenterPoint(), origin.x, origin.y) : undefined
    this.layer.updateItem(this.textRecord(obj, id, td))
    this.shown.set(id, td)
    if (widen) {
      const min = this.minWidthOf(obj)
      if (min > td.width) {
        td = { ...td, width: roundPositive(min) }
        setTextData(obj, td)
        this.layer.updateItem(this.textRecord(obj, id, td))
        this.shown.set(id, td)
      }
    }
    this.sizeFromLayer(obj, !sync.keepWidth, sync.build === true)
    if (anchor && origin) obj.setPositionByOrigin(anchor, origin.x, origin.y)
    obj.setCoords()
    this.placed.delete(id)
    this.place(obj)
  }

  /**
   * Rule L5 of the Slice 8 plan: every text that joined or left a frame keeping its cards arranged, or
   * whose frame started or stopped arranging, since its proxy was last sized, is drawn again by its new
   * rule and its proxy sized from that card. Its record is left alone: a card that leaves is drawn as
   * wide as its longest word again without storing that width, as when a font loads late.
   */
  syncLayoutWrap() {
    if (this.disposed) return
    for (const o of this.canvas.getObjects()) {
      const id = idOf(o)
      if (!id || !textDataOf(o)) continue
      if (this.sizedInLayout.get(id) !== this.inLayout(o)) this.syncCard(o, { keepWidth: true })
    }
  }

  /** Whether a text's card is drawn as in an arranged frame (rule L5). */
  inLayout(obj: FabricObject): boolean {
    return this.opts.inLayout?.(obj) === true
  }

  /** Every text proxy sized from its card (`fit`, and after fonts load). */
  syncAllCards(sync: CardSync = {}) {
    if (this.disposed) return
    for (const o of this.canvas.getObjects()) if (textDataOf(o)) this.syncCard(o, sync)
    const active = this.canvas.getActiveObject()
    if (active instanceof ActiveSelection) active.triggerLayout?.()
    this.canvas.requestRenderAll()
  }

  /** The narrowest width a text allows (scene units): its widest word, or grapheme on a drawn box. */
  minWidthOf(obj: FabricObject): number {
    const id = idOf(obj)
    const body = id ? this.layer.bodyOf(id) : undefined
    const td = textDataOf(obj)
    if (!body || !id || !td) return 0
    // On paper: the words' floor, plus the padding on both sides.
    const rec = this.textRecord(obj, id, td)
    return this.layer.measurer.measureMinWidth(body, innerText(rec)) + 2 * paperPad(rec).x
  }

  /**
   * A bound on the box a frame preview builds for this record (`renderFrameBitmap.ts`, at
   * `effectiveCardWidth`), from what the layer has already laid out, or undefined when it has not:
   * the built box's exact width (the live width, widened as a click-created box is when built from
   * a record by its longest word in plain sans, measured once per text and size), and the live
   * height, never less than the built box's (a wider box wraps into no more lines).
   */
  builtCardBound(rec: TextRecord & LayoutWrap): Size | undefined {
    const live = this.layer.widthOf(rec.id)
    const height = this.layer.heightOf(rec.id)
    if (live === undefined || height === undefined) return undefined
    let width = Math.max(live, rec.width)
    if (!isDrawn(rec)) {
      const key = `${rec.fontSize}|${rec.surface ?? ''}|${rec.text}`
      let plain = this.plainWords.get(key)
      if (plain === undefined) {
        if (this.plainWords.size > 500) this.plainWords.clear()
        plain = minCardWidth({ text: rec.text, fontSize: rec.fontSize, width: 0 }, this.host.ownerDocument) + 2 * paperPad(rec).x
        this.plainWords.set(key, plain)
      }
      width = Math.max(width, plain)
    }
    return { width, height }
  }

  /**
   * The size of a proxy built from this record, without putting it on the board: its card laid
   * out on a hidden element with the layer's own rules and measurer, at the width the proxy a
   * record makes takes (`effectiveCardWidth`).
   */
  measureRecord(rec: TextRecord): Size {
    const doc = this.host.ownerDocument
    const width = paperWidth(rec, doc, effectiveCardWidth)
    // The words' own box, laid out alone: the paper's padding goes round it.
    const inner = innerText(rec)
    const pad = paperPad(rec)
    const body = this.probeBody()
    body.style.width = `${width - 2 * pad.x}px`
    renderCardBody(body, inner)
    return { width, height: this.layer.measurer.measureHeight(body, inner) + 2 * pad.y }
  }

  /**
   * Caption snapping: the size a text will have once it is a caption, a drawn box built from its
   * record (as `captionSnapLayer.ts` `makeSnapCaption` builds one on the Fabric path).
   */
  captionSize(obj: FabricObject): { width: number; height: number; fontSize: number } | null {
    const rec = toRecord(obj)
    if (rec?.type !== 'text') return null
    const size = this.measureRecord({ ...rec, minHeight: rec.minHeight ?? 0 })
    return { ...size, fontSize: rec.fontSize }
  }

  private probeBody(): HTMLElement {
    if (this.probe?.isConnected) return this.probe
    const doc = this.host.ownerDocument
    const holder = doc.createElement('div')
    holder.setAttribute('aria-hidden', 'true')
    holder.style.cssText = 'position:absolute;left:-100000px;top:0;visibility:hidden;contain:layout style'
    const body = doc.createElement('div')
    body.className = 'scene-text-body'
    holder.append(body)
    doc.body.append(holder)
    this.probe = body
    return body
  }

  // ---- following Fabric --------------------------------------------------------------------------

  /** Runs on every Fabric render of the main canvas, before anything is drawn on it. */
  private render() {
    if (this.disposed) return
    const objs = this.canvas.getObjects()
    if (this.fontsPending && !this.opts.gestureActive()) {
      this.fontsPending = false
      this.applyFonts()
    }
    let changed = this.syncContent(objs)
    const vpt = this.canvas.viewportTransform
    const size = { width: this.canvas.getWidth(), height: this.canvas.getHeight() }
    const view = `${vpt.join(',')}|${size.width}|${size.height}`
    if (view !== this.view) {
      this.view = view
      this.layer.setViewportTransform(vpt)
      changed = true
    }
    if (this.placeAll(objs)) changed = true
    if (this.syncMoving()) changed = true
    this.syncLifted(objs)
    // Idle items wholly outside the view skip layout and paint; moving ones stay drawn. Whatever
    // moved or re-sized an item since the last render (also outside a render) counts.
    if (changed || this.cullPending) {
      this.cullPending = false
      this.layer.cull(size)
    }
  }

  /** Apply changed playback settings before the next frame, keeping a playing slot in place. */
  syncVideo(obj: FabricObject) {
    const id = idOf(obj)
    if (!id || !videoDataOf(obj) || this.disposed) return
    if (!this.layer.elementOf(id)) this.syncContent(this.canvas.getObjects())
    this.layer.updateItem(this.layerRecord(obj)!)
    this.shown.set(id, this.shownKey(obj))
    this.placed.delete(id)
    this.place(obj)
  }

  /** Gives the layer what changed since it was last given the scene. True when anything did. */
  private syncContent(objs: readonly FabricObject[]): boolean {
    const order = objs.map((o) => idOf(o) ?? '').join('\n')
    if (order !== this.order) {
      this.order = order
      const scene: Scene = { frames: [], objects: [] }
      for (const o of objs) {
        const rec = this.layerRecord(o)
        if (!rec) continue
        if ('type' in rec) scene.objects.push(rec)
        else scene.frames.push(rec)
      }
      this.layer.setRecords(scene)
      this.shown.clear()
      this.framed.clear()
      for (const o of objs) {
        const id = idOf(o) ?? ''
        this.shown.set(id, this.shownKey(o))
        if (textDataOf(o)) this.framed.set(id, ownerOf(o) !== undefined)
      }
      this.placed.clear()
      return true
    }
    let changed = false
    for (const o of objs) {
      const id = idOf(o)
      const key = this.shownKey(o)
      const inFrame = textDataOf(o) ? ownerOf(o) !== undefined : undefined
      if (!id || (this.shown.get(id) === key && (inFrame === undefined || this.framed.get(id) === inFrame))) continue
      const rec = this.layerRecord(o)
      if (!rec) continue
      this.layer.updateItem(rec)
      this.shown.set(id, key)
      if (inFrame !== undefined) this.framed.set(id, inFrame)
      this.placed.delete(id)
      changed = true
    }
    return changed
  }

  /** Redraw when a card's data is replaced, or a frame's size or fill changes. */
  private shownKey(o: FabricObject): unknown {
    return textDataOf(o) ?? imageDataOf(o) ?? videoDataOf(o) ?? `${o.width}|${o.height}|${frameFillOf(o) ?? ''}`
  }

  /**
   * The record the layer draws an item from. Geometry is left out (each item is placed from its
   * proxy's matrix instead), so moving an item never draws it again; a frame's untransformed
   * size and a text's unscaled card are kept.
   */
  private layerRecord(o: FabricObject): FrameRecord | ObjectRecord | null {
    const id = idOf(o)
    if (!id) return null
    if (isFrame(o)) return { id, name: frameNameOf(o) ?? '', fill: frameFillOf(o), left: 0, top: 0, width: o.width, height: o.height }
    const td = textDataOf(o)
    if (td) {
      const rec = this.textRecord(o, id, td)
      this.opts.onTextShown?.(rec)
      return rec
    }
    const video = videoDataOf(o)
    if (video) return { id, type: 'video', ...video, left: 0, top: 0, angle: 0, scaleX: 1, scaleY: 1 }
    const rec = toRecord(o)
    if (rec?.type !== 'image') return null
    const crop = imageCropOf(o as FabricImage)
    const image: ImageRecord = { id, type: 'image', assetId: rec.assetId, left: 0, top: 0, angle: 0, scaleX: 1, scaleY: 1, ...(crop && { crop }) }
    return image
  }

  /** The record the layer draws a text from: its data, marked when it is in an arranged frame (rule L5) or any frame. */
  private textRecord(obj: FabricObject, id: string, td: TextData): TextRecord & LayoutWrap {
    const frameId = ownerOf(obj)
    return {
      id,
      type: 'text',
      left: 0,
      top: 0,
      angle: 0,
      ...td,
      ...(frameId !== undefined && { frameId }),
      ...(this.inLayout(obj) && { inLayout: true }),
    }
  }

  /**
   * A text proxy takes its card's effective width and measured height, and its narrowest width for
   * side handles. `holdWidth`: a card drawn wider than its stored wrap width (its widest word is
   * wider) makes that its wrap width, as a Fabric text box widens itself when it lays its text out.
   * `build`: the proxy was just built from its record, so the wrap width is first the one Fabric
   * builds such a box at (`effectiveCardWidth`).
   */
  private sizeFromLayer(o: FabricObject, holdWidth = true, build = false) {
    const id = idOf(o)
    if (!id) return
    const built = textDataOf(o)
    if (build && built) {
      const width = paperWidth(this.textRecord(o, id, built), this.host.ownerDocument, effectiveCardWidth)
      if (width > built.width) {
        const held = { ...built, width }
        setTextData(o, held)
        this.layer.updateItem(this.textRecord(o, id, held))
        this.shown.set(id, held)
      }
    }
    const width = this.layer.widthOf(id)
    const height = this.layer.heightOf(id)
    if (width === undefined || height === undefined) return
    const td = textDataOf(o)
    if (holdWidth && td && width > td.width) {
      const held = { ...td, width }
      setTextData(o, held)
      this.layer.updateItem(this.textRecord(o, id, held))
      this.shown.set(id, held)
    }
    this.sizedInLayout.set(id, this.inLayout(o))
    if (o instanceof ProxyRect) o.minTextWidth = Math.min(this.minWidthOf(o), width)
    o.set({ width, height })
    o.setCoords()
  }

  /** Places every item whose proxy moved, turned, scaled or changed size. True when any did. */
  private placeAll(objs: readonly FabricObject[]): boolean {
    let any = false
    for (const o of objs) if (this.place(o)) any = true
    return any
  }

  private place(o: FabricObject): boolean {
    const id = idOf(o)
    if (!id) return false
    const redrawn = this.holdScaledHeight(o, id)
    const m = o.calcTransformMatrix()
    const key = `${m.join(',')}|${o.width}|${o.height}`
    if (!redrawn && this.placed.get(id) === key) return false
    this.layer.setItemMatrix(id, m, { width: o.width, height: o.height })
    this.placed.set(id, key)
    this.cullPending = true
    return true
  }

  /**
   * What is drawn during a gesture is what the record would be if it ended now: a fixed-height text
   * being scaled (alone or in a selection) is drawn at its record's held height (`toRecord`: never
   * below the least one for the scaled size), not its height times the scale, so nothing jumps on
   * release. A text in a selection being scaled takes that height as its proxy's too, so its border
   * agrees; a text scaled alone keeps its proxy's (Fabric works its scale out from it as the pointer
   * moves), and its card can then reach a little below its border until it settles. True when the card
   * was drawn again. A text in a Rows frame keeps its scale (rule R5), so its card is drawn at its own
   * height times that scale and nothing is held.
   */
  private holdScaledHeight(o: FabricObject, id: string): boolean {
    const td = textDataOf(o)
    if (!td) return false
    let held: number | undefined
    if (td.height !== undefined && !isTile(o)) {
      const { sx, sy } = absoluteScaleOf(o)
      const rec = sx !== 1 || sy !== 1 ? toRecord(o) : null
      if (rec?.type === 'text' && rec.height !== undefined) held = rec.height / sy
    }
    const redrawn = this.layer.setHeldHeight(id, held)
    if (held !== undefined && o.group instanceof ActiveSelection && o.height !== held) {
      o.set({ height: held })
      o.setCoords()
    }
    return redrawn
  }

  /** The items Fabric is transforming right now are composited on their own layer and never culled. */
  private syncMoving(): boolean {
    const t = this.canvas._currentTransform
    const targets = t ? (t.target instanceof ActiveSelection ? t.target.getObjects() : [t.target]) : []
    const now = new Set(targets.map((o) => idOf(o)).filter((id): id is string => id !== undefined))
    let changed = false
    for (const id of this.moving) {
      if (now.has(id)) continue
      this.layer.setMoving(id, false)
      this.moving.delete(id)
      changed = true
    }
    for (const id of now) {
      if (this.moving.has(id)) continue
      this.layer.setMoving(id, true)
      this.moving.add(id)
      changed = true
    }
    return changed
  }

  /**
   * Drag lift (`feedbackLayer.ts`): an item Fabric would draw with a shadow (a proxy paints
   * nothing, so it never shows one) is drawn lifted by the layer instead, with that shadow as
   * Fabric draws a non-scaling one (`_setShadow`): offset and blur times the board's zoom (and the
   * device pixel ratio, in device pixels), never the item's own scale, and in screen directions,
   * whatever the item's rotation, because a canvas shadow ignores the drawing transform.
   *
   * It is an SVG filter per lifted item, given in the item's own units (through the inverse of its
   * linear part): blur, offset, flood and merge, the standard drop shadow. A canvas shadow's
   * Gaussian has a standard deviation of half its `shadowBlur` (HTML canvas spec), which is the
   * filter's `stdDeviation`. Not CSS `drop-shadow()`: Chromium keeps its offset in whole pixels of
   * the element's own units, so on an image enlarged six times an offset of 0.67 became 0 and the
   * shadow came out too light. Measured against a canvas shadow at item scales 0.5 to 6: every
   * pixel of the profile within 1 per channel.
   */
  private syncLifted(objs: readonly FabricObject[]) {
    for (const o of objs) {
      const id = idOf(o)
      const el = id ? this.layer.elementOf(id) : undefined
      if (!el) continue
      const shadow = isFrame(o) ? null : o.shadow
      const m = o.calcTransformMatrix()
      const det = m[0] * m[3] - m[1] * m[2]
      const on = !!shadow && Math.abs(det) > 1e-9
      if (el.classList.contains('is-lifted') !== on) el.classList.toggle('is-lifted', on)
      if (!shadow || !on) {
        if (this.dropLift(id!)) el.style.filter = ''
        continue
      }
      // The offset and the standard deviation at the board's zoom, in the item's own units.
      const { offsetX: ox, offsetY: oy } = shadow
      const dx = (m[3] * ox - m[2] * oy) / det
      const dy = (m[0] * oy - m[1] * ox) / det
      const sx = shadow.blur / 2 / Math.hypot(m[0], m[1])
      const sy = shadow.blur / 2 / Math.hypot(m[2], m[3])
      // The filter region also clips the item itself: room for its ink beyond its box, and the shadow.
      const mx = o.width + Math.abs(dx) + 4 * sx
      const my = o.height + Math.abs(dy) + 4 * sy
      const f = this.liftFilter(id!)
      const set = (node: Element, attrs: Record<string, string | number>) => {
        for (const [k, v] of Object.entries(attrs)) if (node.getAttribute(k) !== String(v)) node.setAttribute(k, String(v))
      }
      set(f.filter, { x: -mx, y: -my, width: o.width + 2 * mx, height: o.height + 2 * my })
      set(f.blur, { stdDeviation: `${sx} ${sy}` })
      set(f.offset, { dx, dy })
      set(f.flood, { 'flood-color': shadow.color })
      const ref = `url("#${f.filter.id}")`
      if (el.style.filter !== ref) el.style.filter = ref
    }
    for (const id of this.liftFilters.keys()) if (!objs.some((o) => idOf(o) === id)) this.dropLift(id)
  }

  /** The lift filter of an item, made when it is first lifted, in one hidden SVG inside the layer. */
  private liftFilter(id: string): LiftFilter {
    const known = this.liftFilters.get(id)
    if (known) return known
    const doc = this.host.ownerDocument
    const ns = 'http://www.w3.org/2000/svg'
    if (!this.liftDefs?.isConnected) {
      const svg = doc.createElementNS(ns, 'svg')
      svg.setAttribute('aria-hidden', 'true')
      svg.setAttribute('width', '0')
      svg.setAttribute('height', '0')
      svg.style.position = 'absolute'
      this.liftDefs = doc.createElementNS(ns, 'defs')
      svg.append(this.liftDefs)
      this.layer.root.append(svg)
    }
    const make = (name: string, attrs: Record<string, string>) => {
      const node = doc.createElementNS(ns, name)
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
      return node
    }
    const filter = make('filter', { id: `yuriful-lift-${++liftSeq}`, filterUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' })
    const blur = make('feGaussianBlur', { in: 'SourceAlpha' })
    const offset = make('feOffset', { result: 'shadow' })
    const flood = make('feFlood', {})
    const merge = make('feMerge', {})
    merge.append(make('feMergeNode', {}), make('feMergeNode', { in: 'SourceGraphic' }))
    filter.append(blur, offset, flood, make('feComposite', { in2: 'shadow', operator: 'in' }), merge)
    this.liftDefs!.append(filter)
    const made = { filter, blur, offset, flood }
    this.liftFilters.set(id, made)
    return made
  }

  /** Removes an item's lift filter; true when it had one. */
  private dropLift(id: string): boolean {
    const f = this.liftFilters.get(id)
    if (!f) return false
    f.filter.remove()
    this.liftFilters.delete(id)
    return true
  }

  // ---- fonts and stills ----------------------------------------------------------------------------

  /**
   * A font finished loading. Cards and proxies change together, never in the middle of a gesture:
   * until it settles, the layer keeps every card as it was laid out (the next render after it
   * applies the font, see `render`).
   */
  readonly onFontsLoaded = () => {
    if (this.disposed) return
    if (this.opts.gestureActive()) {
      this.fontsPending = true
      return
    }
    this.applyFonts()
  }

  /** An idle card's height changed asynchronously (e.g. a `noteImage` finished loading): bring its proxy into step. */
  private onItemResized(id: string) {
    if (this.disposed) return
    if (this.opts.gestureActive()) {
      this.fontsPending = true
      return
    }
    const obj = this.canvas.getObjects().find((o) => idOf(o) === id)
    if (!obj || !textDataOf(obj)) return
    this.syncCard(obj, { keepWidth: true, hold: { x: 'left', y: 'top' } })
    const active = this.canvas.getActiveObject()
    if (active instanceof ActiveSelection) active.triggerLayout?.()
    this.canvas.requestRenderAll()
    this.opts.cardsLaidOut?.()
  }

  private applyFonts() {
    this.layer.refreshTypography()
    this.typographyChanged({ keepWidth: true })
  }

  /** The layer has laid every card out again (it was mounted, or a font loaded): proxies follow at once. */
  private typographyChanged(sync: CardSync) {
    if (this.disposed) return
    // Laying a card out again puts it back at the layer's origin: place everything again at once.
    this.placed.clear()
    this.placeAll(this.canvas.getObjects())
    this.syncAllCards(sync)
    this.canvas.requestRenderAll()
    this.opts.cardsLaidOut?.()
  }

  isAnimatedAsset(assetId: string): boolean {
    return Boolean(this.stills.get(assetId))
  }

  animatedLabel(assetId: string): string {
    return this.assets.bytes(assetId)?.type.toLowerCase() === 'image/gif' ? 'GIF' : 'ANIM'
  }

  isAnimatedPlaying(id: string): boolean {
    return this.playingAnimated.has(id)
  }

  toggleAnimatedPlay(id: string): boolean {
    if (this.playingAnimated.has(id)) this.playingAnimated.delete(id)
    else this.playingAnimated.add(id)
    const obj = this.canvas.getObjects().find((o) => idOf(o) === id)
    if (obj) {
      const shown = this.layerRecord(obj)
      if (shown) this.layer.updateItem(shown, true)
      this.placed.delete(id)
      this.place(obj)
      this.canvas.requestRenderAll()
    }
    return this.playingAnimated.has(id)
  }

  /**
   * A still (first frame) of an image that can animate, so it stays still as on the canvas
   * (`stillImage.ts`), made once per asset from the bytes the asset cache keeps. Until it is
   * ready, and for an image that cannot animate, the decoded image is shown.
   */
  private still(assetId: string): string | undefined {
    const known = this.stills.get(assetId)
    if (known !== undefined) return known ?? undefined
    this.stills.set(assetId, null)
    const asset = this.assets.bytes(assetId)
    const el = this.assets.get(assetId)
    if (!asset || !el || !canAnimate(asset.type)) return undefined
    void stillFrame(asset, el)
      .then((blob) => {
        if (!blob || this.disposed) return
        const url = URL.createObjectURL(blob)
        this.urls.push(url)
        this.stills.set(assetId, url)
        for (const o of this.canvas.getObjects()) {
          const id = idOf(o)
          const rec = toRecord(o)
          if (!id || !imageDataOf(o) || rec?.type !== 'image' || rec.assetId !== assetId) continue
          const shown = this.layerRecord(o)
          if (shown) this.layer.updateItem(shown, true)
          this.placed.delete(id)
          this.place(o)
        }
        this.canvas.requestRenderAll()
        this.opts.onAnimatedReady?.()
      })
      .catch(() => {
        /* the decoded image stays shown */
      })
    return undefined
  }
}
