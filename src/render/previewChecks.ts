import { FRAME_FILL } from '../editor/objects.ts'
import {
  bitmapCardHost, frameBitmapSize, layoutBitmapCard, paperLook, renderSceneRegionToCanvas, type PictureSource,
} from '../editor/renderFrameBitmap.ts'
import { DomCardMeasurer, inArrangedFrame, LINE_PITCH } from '../editor/sceneLayer.ts'
import { DEFAULT_BOARD_STYLE } from '../model/appearance.ts'
import { captionBackground, round, textScaleOf, valuesEqual } from '../model/doc.ts'
import { arrangedLayout } from '../model/frameLayout.ts'
import { sourceToScene } from '../model/crop.ts'
import { paperPad } from '../model/paper.ts'
import { DEFAULT_FONT, DEFAULT_TEXT_COLOR, HEADING_SCALE, isHeadingLevel } from '../model/richText.ts'
import { boxOf } from '../model/sizes.ts'
import type { WaitingBox } from '../model/proposals/pendingBatch.ts'
import type { BoardDoc, FrameRecord, ObjectRecord, TextRecord } from '../model/types.ts'
import type { Rect } from '../model/viewport.ts'
import type { MeasuredBox, PreviewCheckResult } from './protocol.ts'

export interface ProposalScope {
  ids: ReadonlySet<string>
  // Highlight-only requests give us the after image, without a change kind or old style.
  before?: BoardDoc
  restyled?: ReadonlySet<string>
}

const edges = ['left', 'right', 'top', 'bottom'] as const
const horizontal = (a: Rect, b: Rect) => Math.min(a.right, b.right) - Math.max(a.left, b.left)
const vertical = (a: Rect, b: Rect) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
const intersects = (a: Rect, b: Rect) => horizontal(a, b) > 0 && vertical(a, b) > 0
const outside = (a: Rect, b: Rect, tolerance: number) =>
  a.left < b.left - tolerance || a.top < b.top - tolerance || a.right > b.right + tolerance || a.bottom > b.bottom + tolerance

function name(rec: ObjectRecord | FrameRecord) {
  const fallback = rec.code ?? rec.id
  if (!('type' in rec)) return rec.name || fallback
  const words = (rec.type === 'text' ? rec.text : rec.agentDescription)?.trim().replace(/\s+/g, ' ')
  if (!words) return fallback
  return words.length > 36 ? words.slice(0, 35) + '…' : words
}

function style(rec: FrameRecord | TextRecord) {
  if (!('type' in rec)) return rec.fill?.toLowerCase() ?? 'default'
  return `${rec.font ?? DEFAULT_FONT}, ${rec.fontSize} px, ${rec.color?.toLowerCase() ?? DEFAULT_TEXT_COLOR}, ${rec.surface === 'card' ? 'paper' : 'bare'}, ${rec.captionBackground?.toLowerCase() ?? 'default'} background`
}

function luminance(r: number, g: number, b: number) {
  function linear(channel: number) {
    const c = channel / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

function solid(hex: string) {
  const n = parseInt(hex.slice(1), 16)
  return luminance(n >> 16, (n >> 8) & 255, n & 255)
}

type Boxes = ReadonlyMap<string, Rect>
type Images = ReadonlyMap<string, PictureSource>

async function backdropLuminances(
  board: BoardDoc, boxes: Boxes, images: Images, rec: TextRecord, wordRects: readonly Rect[],
): Promise<number[]> {
  const card = paperLook(rec)?.fill ?? rec.captionBackground
  const opaque = captionBackground(card)
  if (opaque) return [solid(opaque)]
  const overlay = card === 'transparent' ? undefined : card

  const fullBox = boxes.get(rec.id)!
  const targets = wordRects.length ? wordRects : [fullBox]
  const region: Rect = wordRects.length ? {
    left: Math.min(...targets.map(r => r.left)),
    top: Math.min(...targets.map(r => r.top)),
    right: Math.max(...targets.map(r => r.right)),
    bottom: Math.max(...targets.map(r => r.bottom)),
  } : fullBox
  const background = board.appearance?.style?.background ?? DEFAULT_BOARD_STYLE.background
  let fill = background
  let partial = false
  // Frames paint in board order under every object, regardless of stored membership.
  for (const frame of board.frames) {
    const box = boxes.get(frame.id)!
    if (frame.fill === 'transparent' || !intersects(region, box)) continue
    partial = outside(region, box, 0) || (frame.fill !== undefined && !captionBackground(frame.fill))
    if (!partial) fill = frame.fill ?? FRAME_FILL
  }
  const objects = []
  for (const other of board.objects) {
    if (other.id === rec.id) break
    if (other.type !== 'text' && intersects(region, boxes.get(other.id)!)) objects.push(other)
  }
  if (!overlay && !partial && !objects.length) return [solid(fill)]

  // Use the bitmap painter for crops, rotations, alpha and video posters. No pattern,
  // names, badges, wires or foreground objects in the contrast sample.
  const rw = Math.max(1, region.right - region.left)
  const rh = Math.max(1, region.bottom - region.top)
  const size = frameBitmapSize({ width: rw, height: rh }, 64)
  const { canvas } = await renderSceneRegionToCanvas({ ...board, objects }, region, {
    size, background, getImage: id => images.get(id),
  })
  const ctx = canvas.getContext('2d')
  if (!ctx?.getImageData) return [solid(fill)]
  if (overlay) {
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = overlay
    ctx.fillRect(0, 0, size.width, size.height)
  }
  let pixels: Uint8ClampedArray
  try {
    pixels = ctx.getImageData(0, 0, size.width, size.height).data
  } catch {
    return [solid(fill)]
  }
  const sx = size.width / rw
  const sy = size.height / rh
  const medians: number[] = []
  for (const rect of targets) {
    const x0 = Math.max(0, Math.min(size.width - 1, Math.floor((rect.left - region.left) * sx)))
    const y0 = Math.max(0, Math.min(size.height - 1, Math.floor((rect.top - region.top) * sy)))
    const x1 = Math.max(x0 + 1, Math.min(size.width, Math.ceil((rect.right - region.left) * sx)))
    const y1 = Math.max(y0 + 1, Math.min(size.height, Math.ceil((rect.bottom - region.top) * sy)))
    const values: number[] = []
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        const idx = (py * size.width + px) * 4
        if (idx + 2 >= pixels.length) continue
        values.push(luminance(pixels[idx]!, pixels[idx + 1]!, pixels[idx + 2]!))
      }
    }
    if (!values.length) continue
    values.sort((a, b) => a - b)
    medians.push(values[Math.floor(values.length / 2)]!)
  }
  return medians.length ? medians : [solid(fill)]
}

async function contrast(board: BoardDoc, boxes: Boxes, images: Images, rec: TextRecord, wordRects: readonly Rect[]) {
  const ink = solid(rec.color ?? DEFAULT_TEXT_COLOR)
  const backs = await backdropLuminances(board, boxes, images, rec, wordRects)
  let worst = Infinity
  for (const back of backs) {
    const ratio = (Math.max(ink, back) + 0.05) / (Math.min(ink, back) + 0.05)
    if (ratio < worst) worst = ratio
  }
  return Number.isFinite(worst) ? worst : 21
}

function needsWordRects(board: BoardDoc, boxes: Boxes, rec: TextRecord): boolean {
  const card = paperLook(rec)?.fill ?? rec.captionBackground
  if (captionBackground(card)) return false
  const region = boxes.get(rec.id)!
  for (const frame of board.frames) {
    const box = boxes.get(frame.id)!
    if (frame.fill === 'transparent' || !intersects(region, box)) continue
    if (outside(region, box, 0) || (frame.fill !== undefined && !captionBackground(frame.fill))) return true
  }
  for (const other of board.objects) {
    if (other.id === rec.id) break
    if (other.type !== 'text' && intersects(region, boxes.get(other.id)!)) return true
  }
  return false
}

// Count the actual lines inside paragraphs and collect actual word bounding rects,
// excluding headings and empty trailing space inside wide or fixed-height boxes.
function typography(rec: TextRecord, arranged: Set<string>, box: Rect, collectWords: boolean) {
  const scale = textScaleOf(rec)
  const base = rec.fontSize * scale
  const measureLines = !rec.captionOf && rec.text.length >= 30
  if (!measureLines && !rec.blocks && !rec.headings && !collectWords) return { smallest: base, wordRects: [] as Rect[] }
  const host = bitmapCardHost()
  try {
    const { body } = layoutBitmapCard(host, inArrangedFrame(rec, arranged), new DomCardMeasurer())
    let smallest = Infinity
    let lines = 0
    let chars = 0
    let measured = false
    const wordRects: Rect[] = []
    const bodyRect = body.getBoundingClientRect()
    const pad = paperPad(rec)
    const canRange = typeof document.createRange === 'function' && bodyRect.width > 0 && bodyRect.height > 0
    const collectWordRects = (el: Element) => {
      if (!canRange) return
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      let node: Node | null
      while ((node = walker.nextNode())) {
        if (!node.textContent?.trim()) continue
        const range = document.createRange()
        range.selectNodeContents(node)
        const at = { left: rec.left, top: rec.top, angle: rec.angle, scaleX: scale, scaleY: scale }
        for (const r of range.getClientRects()) {
          if (r.width <= 0.5 || r.height <= 0.5) continue
          const lx0 = pad.x + r.left - bodyRect.left
          const ly0 = pad.y + r.top - bodyRect.top
          const lx1 = pad.x + r.right - bodyRect.left
          const ly1 = pad.y + r.bottom - bodyRect.top
          const corners = [
            { x: lx0, y: ly0 }, { x: lx1, y: ly0 }, { x: lx0, y: ly1 }, { x: lx1, y: ly1 },
          ].map(p => sourceToScene(p, at))
          const left = Math.max(box.left, Math.min(box.right, Math.min(...corners.map(p => p.x))))
          const top = Math.max(box.top, Math.min(box.bottom, Math.min(...corners.map(p => p.y))))
          const right = Math.max(left, Math.min(box.right, Math.max(...corners.map(p => p.x))))
          const bottom = Math.max(top, Math.min(box.bottom, Math.max(...corners.map(p => p.y))))
          if (right - left > 0.5 && bottom - top > 0.5) wordRects.push({ left, top, right, bottom })
        }
      }
    }
    for (const el of body.querySelectorAll('p, pre, h1, h2, h3')) {
      const words = el.textContent ?? ''
      if (!words.trim()) continue
      collectWordRects(el)
      const level = Number(el.tagName.slice(1))
      if (isHeadingLevel(level)) {
        smallest = Math.min(smallest, base * HEADING_SCALE[level])
        continue
      }
      smallest = Math.min(smallest, base)
      if (!measureLines) continue
      chars += Array.from(words.replace(/\n/g, '')).length
      const height = el.getBoundingClientRect().height
      const line = parseFloat(getComputedStyle(el).lineHeight)
      if (height && line) measured = true
      lines += height && line ? Math.max(1, Math.round(height / line)) : words.split('\n').length
    }
    if (lines && !measured && rec.drawnHeight && !rec.height && !rec.minHeight && !rec.headings && !rec.blocks) {
      lines = Math.max(lines, Math.round((rec.drawnHeight - 2 * pad.y) / (rec.fontSize * LINE_PITCH)))
    }
    return { smallest: Number.isFinite(smallest) ? smallest : base, average: lines ? chars / lines : undefined, wordRects }
  } finally {
    host.remove()
  }
}

function checkPairs(
  boxes: MeasuredBox[], names: ReadonlyMap<string, string>, moved: ReadonlySet<string>,
  { refusals, warnings }: PreviewCheckResult,
) {
  for (const [i, a] of boxes.entries()) {
    if (!moved.has(a.id)) continue
    const frame = a.kind === 'frame'
    const label = frame ? 'Frame' : a.kind === 'text' ? 'Text' : a.kind === 'video' ? 'Video' : 'Picture'
    const first = `${label} “${names.get(a.id)}”`
    for (const [j, b] of boxes.entries()) {
      if (i === j || (j < i && moved.has(b.id)) || frame !== (b.kind === 'frame')) continue
      const dx = horizontal(a, b)
      const dy = vertical(a, b)
      if (dx > 1 && dy > 1 && (frame || (a.kind === 'text' && b.kind === 'text'))) {
        refusals.push(`${first} overlaps ${frame ? 'frame' : 'text'} “${names.get(b.id)}”.`)
      } else if (frame && dx > 1) {
        const [upper, lower] = a.top < b.top ? [a, b] : [b, a]
        const gap = lower.top - upper.bottom
        if (gap >= -1 && gap < 36) {
          refusals.push(`Frame “${names.get(lower.id)}” is too close to “${names.get(upper.id)}” for its name to fit (${round(Math.max(0, gap))} px clear).`)
        }
      }
      if (a.frameId !== b.frameId || dx < -240 || dy < -240) continue
      for (const edge of edges) {
        const offset = Math.abs(a[edge] - b[edge])
        if (offset > 0.5 && offset <= 12) {
          warnings.push(`${first} ${edge} edge is ${round(offset)} px from “${names.get(b.id)}” (${round(a[edge])} vs ${round(b[edge])}). Fine if intended.`)
        }
      }
    }
  }
}

/** What lands on something another proposal waits to add. Only the owner knows which will be accepted, so it is never refused. */
function checkWaiting(boxes: MeasuredBox[], names: ReadonlyMap<string, string>, moved: ReadonlySet<string>, waiting: readonly WaitingBox[], warnings: string[]) {
  for (const box of boxes) {
    if (!moved.has(box.id)) continue
    const told = new Set<string>()
    for (const other of waiting) {
      // Frames meet frames and cards meet cards. A loose card also meets a frame.
      const apart = box.kind === 'frame' ? other.kind !== 'frame' : other.kind === 'frame' && box.frameId !== undefined
      if (apart || told.has(other.proposal) || horizontal(box, other) <= 1 || vertical(box, other) <= 1) continue
      told.add(other.proposal)
      const label = box.kind === 'frame' ? 'Frame' : box.kind === 'text' ? 'Text' : box.kind === 'video' ? 'Video' : 'Picture'
      warnings.push(`${label} “${names.get(box.id)}” overlaps “${other.name}”, which proposal ${other.proposal} is waiting to add. Fine if intended.`)
    }
  }
}

/** Run on the final, settled scene while the preview's fonts and bitmaps are still live. `waiting`: what other proposals would add. */
export async function checkPreview(
  board: BoardDoc, boxes: MeasuredBox[], images: Images, failedAssets: ReadonlySet<string>, scope?: ProposalScope, waiting: readonly WaitingBox[] = [],
): Promise<PreviewCheckResult> {
  const result: PreviewCheckResult = { refusals: [], warnings: [] }
  const { refusals, warnings } = result
  const byId = new Map(boxes.map(b => [b.id, b]))
  const before = scope?.before
  const previous = new Map((before ? [...before.frames, ...before.objects] : []).map(rec => [rec.id, rec]))
  const oldBoxes = new Map<string, Rect>()
  const checked = new Set(scope?.ids ?? byId.keys())
  // Track items whose geometry is new or actually changed (so color-only restyles never trigger pre-existing layout faults).
  const moved = new Set<string>(before ? [] : checked)
  const removedBackdrops: Rect[] = []
  if (before) {
    for (const [id, rec] of previous) {
      const old = boxOf(rec, before)
      oldBoxes.set(id, old)
      const box = byId.get(id)
      if (!box) {
        if (!('type' in rec) || rec.type !== 'text') removedBackdrops.push(old)
        continue
      }
      const oldFrameId = 'frameId' in rec ? rec.frameId : undefined
      if (box.frameId !== oldFrameId || edges.some(edge => Math.abs(box[edge] - old[edge]) > 0.005)) {
        checked.add(id)
        moved.add(id)
      }
    }
    for (const id of checked) if (!previous.has(id)) moved.add(id)
  }
  const records = [...board.frames, ...board.objects]
  const names = new Map(records.map(rec => [rec.id, name(rec)]))
  for (const id of failedAssets) {
    const picture = board.objects.find(rec => rec.type === 'image' ? rec.assetId === id : rec.type === 'video' && rec.posterAssetId === id)
    refusals.push(`Picture “${picture ? name(picture) : id}” did not load.`)
  }
  checkPairs(boxes, names, moved, result)
  checkWaiting(boxes, names, moved, waiting, warnings)

  for (const group of [board.frames, board.objects.filter(rec => rec.type === 'text')]) {
    if (group.length < 2 || (scope && !before)) continue
    const counts = new Map<string, number>()
    for (const rec of group) {
      const value = style(rec)
      counts.set(value, (counts.get(value) ?? 0) + 1)
    }
    for (const rec of group) {
      if (!checked.has(rec.id)) continue
      const old = previous.get(rec.id)
      const value = style(rec)
      if (counts.get(value) !== 1) continue
      if (old) {
        if (!scope?.restyled?.has(rec.id) || ('type' in old && old.type !== 'text')) continue
        if (style(old) === value) continue
      }
      warnings.push('type' in rec
        ? `Text “${name(rec)}” uses ${value}, unlike any other text box on the board. Fine if intended.`
        : `Frame “${name(rec)}” uses fill ${value}, which no other frame on the board uses. Fine if intended.`)
    }
  }

  const arranged = new Set(board.frames.filter(f => arrangedLayout(f.layout)).map(f => f.id))
  const changedBackdrops = boxes.filter(box => checked.has(box.id) && box.kind !== 'text')
  for (const rec of board.objects) {
    const box = byId.get(rec.id)!
    const direct = checked.has(rec.id)
    const oldRec = previous.get(rec.id)
    const frame = rec.frameId && byId.get(rec.frameId)
    if (frame && (moved.has(rec.id) || moved.has(frame.id)) && outside(box, frame, 1)) {
      const oldBox = oldBoxes.get(rec.id)
      const oldFrame = oldBoxes.get(frame.id)
      const wasMember = oldRec !== undefined && 'frameId' in oldRec && oldRec.frameId === rec.frameId
      if (!wasMember || !oldBox || !oldFrame || !outside(oldBox, oldFrame, 1)) {
        const kind = rec.type === 'text' ? 'Text' : rec.type === 'video' ? 'Video' : 'Picture'
        refusals.push(`${kind} “${name(rec)}” extends past frame “${names.get(frame.id)}”.`)
      }
    }
    if (rec.type !== 'text' || !rec.text.trim()) continue
    if (!direct) {
      // An unchanged card can lose contrast when the fill or picture below
      // it changes or is removed. Only report a new failure, never an old one in the area.
      const backdropTouched = changedBackdrops.some(next => {
        const old = oldBoxes.get(next.id)
        return intersects(next, box) || (old && intersects(old, box))
      }) || removedBackdrops.some(old => intersects(old, box))
      if (!before || rec.surface || captionBackground(rec.captionBackground) || !backdropTouched) continue
    }
    const collectWords = needsWordRects(board, byId, rec) || (!direct && before !== undefined && needsWordRects(before, oldBoxes, rec))
    const { smallest, average, wordRects } = typography(rec, arranged, box, collectWords)
    const textMetricsChanged = !oldRec || !('type' in oldRec) || oldRec.type !== 'text' ||
      oldRec.width !== rec.width || oldRec.font !== rec.font || oldRec.fontSize !== rec.fontSize ||
      oldRec.surface !== rec.surface || oldRec.text !== rec.text || !valuesEqual(oldRec.blocks, rec.blocks)
    if (direct && textMetricsChanged && average !== undefined && average < 30) {
      warnings.push(`Text “${name(rec)}” averages ${round(average, 1)} characters a line (${round(rec.width * textScaleOf(rec))} px wide). Fine if intended.`)
    }
    const required = smallest >= 24 ? 3 : 4.5
    const ratio = await contrast(board, byId, images, rec, wordRects)
    if (ratio >= required) continue
    if (!direct && before && await contrast(before, oldBoxes, images, rec, wordRects) < required) continue
    // A failure rounded up to the threshold would read like a pass.
    let measured = ratio.toFixed(1)
    if (Number(measured) >= required) measured = round(ratio) < required ? ratio.toFixed(2) : `just under ${required}`
    refusals.push(`Text “${name(rec)}” has contrast ${measured}:1. It needs ${required}:1.`)
  }
  return result
}
