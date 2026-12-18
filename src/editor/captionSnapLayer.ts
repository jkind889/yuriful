import type { FabricObject } from 'fabric'
import { captionImageBounds, captionPlacement } from '../model/captions.ts'
import { snapCandidate, storedSnapSide } from '../model/captionSnap.ts'
import type { SnapCandidate, SnapImage } from '../model/captionSnap.ts'
import type { CaptionSide } from '../model/types.ts'
import type { Point, Rect } from '../model/viewport.ts'
import { arrangedLayoutOf } from './frameArrange.ts'
import { ACCENT, captionOf, idOf, imageSizeOf, isFrame, isMedia, isLocked, toRecord } from './objects.ts'

export interface CaptionSnapPreview extends SnapCandidate {
  readonly textId: string
  readonly frameId?: string
  readonly bounds: Readonly<Rect>
  readonly box: Readonly<Rect>
  readonly size: Readonly<{ width: number; height: number; fontSize: number }>
}

/**
 * The live position and scaled size of a dragged text (Fabric fires object:moving before
 * refreshing aCoords), its caption side and font size. Read only once the
 * text is known to be eligible and the images have been collected, as `findCaptionSnap` always did.
 */
export interface SnapGeometry {
  center: Point
  width: number
  height: number
  side: CaptionSide | undefined
  fontSize: number
}

/**
 * Where an eligible dragged text (`textId`: it has an id, is not being edited, is not locked, is
 * upright and is not blank; each caller checks that first) would land as a caption, or null.
 * `probe` gives the size the text will have once it is a caption (a drawn box); it is asked at
 * most once per drag.
 */
export function snapPreview(
  textId: string,
  geometry: () => SnapGeometry,
  objects: readonly FabricObject[],
  zoom: number,
  previous: CaptionSnapPreview | null,
  probe: () => CaptionSnapPreview['size'] | null,
): CaptionSnapPreview | null {
  const attached = new Map<string, string>()
  for (const obj of objects) {
    const imageId = captionOf(obj)
    const id = idOf(obj)
    if (imageId && id && !attached.has(imageId)) attached.set(imageId, id)
  }
  const images: Array<SnapImage & { frameId?: string }> = []
  for (let i = objects.length - 1; i >= 0; i--) {
    const image = objects[i]
    if (!isMedia(image)) continue
    const rec = toRecord(image)
    if (!rec || rec.type === 'text') continue
    images.push({
      imageId: rec.id, bounds: captionImageBounds(rec, imageSizeOf(image)), frameId: rec.frameId,
      locked: isLocked(image), captionId: attached.get(rec.id),
    })
  }
  const { center: { x, y }, width, height, side, fontSize } = geometry()
  const result = snapCandidate({
    id: textId,
    bounds: { left: x - width / 2, top: y - height / 2, right: x + width / 2, bottom: y + height / 2 },
    attachedSide: side ?? 'under',
  }, images, zoom, fontSize)
  if (!result) return null

  const image = images.find((item) => item.imageId === result.imageId)
  if (!image) return null
  // The text's measurements are constant for the lifetime of this drag.
  const measured = previous?.textId === textId ? previous.size : probe()
  if (!measured) return null
  const size = { width: measured.width, height: measured.height, fontSize: measured.fontSize }
  // Rule Y49 (points 2 and 7): next to a picture in a layout frame the outline shows the caption square to
  // it, as it will land, placed as a caption with no snapped place is (under or over it, the picture's
  // width). The place along the edge is still the one stored on release (`position`, Y49 point 5).
  const square = image.frameId !== undefined && objects.some((o) => isFrame(o) && idOf(o) === image.frameId && arrangedLayoutOf(o) !== undefined)
  const pos = captionPlacement(image.bounds, storedSnapSide(result.side), size, square ? undefined : result.position)
  const boxWidth = square ? pos.width : size.width
  return {
    ...result, textId, frameId: image.frameId, bounds: image.bounds, size,
    box: { left: pos.left, top: pos.top, right: pos.left + boxWidth, bottom: pos.top + size.height },
  }
}

export function drawCaptionSnap(ctx: CanvasRenderingContext2D, preview: CaptionSnapPreview, screen: (p: Point) => Point, accent = ACCENT) {
  const rect = preview.bounds
  const min = screen({ x: rect.left, y: rect.top })
  const max = screen({ x: rect.right, y: rect.bottom })
  const horizontal = preview.side === 'top' || preview.side === 'under'
  const edgeX = preview.side === 'left' ? min.x : max.x
  const edgeY = preview.side === 'top' ? min.y : max.y
  ctx.strokeStyle = accent
  ctx.setLineDash([])
  ctx.lineWidth = 3
  ctx.beginPath()
  ctx.moveTo(horizontal ? min.x : edgeX, horizontal ? edgeY : min.y)
  ctx.lineTo(horizontal ? max.x : edgeX, horizontal ? edgeY : max.y)
  ctx.stroke()

  const a = screen({ x: preview.box.left, y: preview.box.top })
  const b = screen({ x: preview.box.right, y: preview.box.bottom })
  ctx.lineWidth = 1.5
  ctx.setLineDash([5, 3])
  ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y)
}
