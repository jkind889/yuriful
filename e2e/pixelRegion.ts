import type { Page } from '@playwright/test'
import { BOARD_BACKDROP, pagePixels } from './helpers.ts'

/** A second backdrop colour, far from the first, for telling "nothing painted here" from "painted the backdrop's colour". */
const OTHER_BACKDROP = [20, 160, 90] as const

export interface PixelRect {
  width: number
  height: number
  data: Uint8Array
}

export interface ScreenRegion {
  pixel: (x: number, y: number) => [number, number, number, number]
  subRect: (left: number, top: number, width: number, height: number) => PixelRect
}

export interface CapturedRegion extends ScreenRegion {
  painted: (x: number, y: number) => boolean
}

function makeReaders(shot: PixelRect, box: { x: number; y: number }, originX: number, originY: number): ScreenRegion {
  const shotOriginX = Math.round(box.x + originX)
  const shotOriginY = Math.round(box.y + originY)
  return {
    pixel(x: number, y: number): [number, number, number, number] {
      const px = Math.round(box.x + Math.round(x)) - shotOriginX
      const py = Math.round(box.y + Math.round(y)) - shotOriginY
      if (px < 0 || py < 0 || px >= shot.width || py >= shot.height) {
        throw new Error(`pixelRegion: (${x}, ${y}) outside [${originX}, ${originX + shot.width}) x [${originY}, ${originY + shot.height})`)
      }
      const i = (py * shot.width + px) * 4
      return [shot.data[i]!, shot.data[i + 1]!, shot.data[i + 2]!, shot.data[i + 3]!]
    },
    subRect(left: number, top: number, width: number, height: number): PixelRect {
      const sx0 = Math.round(box.x + left) - shotOriginX
      const sy0 = Math.round(box.y + top) - shotOriginY
      const rw = Math.round(width)
      const rh = Math.round(height)
      if (sx0 < 0 || sy0 < 0 || sx0 + rw > shot.width || sy0 + rh > shot.height) {
        throw new Error(`pixelRegion: rect (${left}, ${top}, ${width}, ${height}) outside [${originX}, ${originX + shot.width}) x [${originY}, ${originY + shot.height})`)
      }
      const data = new Uint8Array(rw * rh * 4)
      for (let y = 0; y < rh; y++) {
        const srcRow = ((sy0 + y) * shot.width + sx0) * 4
        data.set(shot.data.subarray(srcRow, srcRow + rw * 4), y * rw * 4)
      }
      return { width: rw, height: rh, data }
    },
  }
}

/** Captures a static canvas region in one screenshot (with `BOARD_BACKDROP`) for in-memory pixel and sub-rect reads. */
export async function screenRegion(page: Page, left: number, top: number, width: number, height: number): Promise<ScreenRegion> {
  const box = await page.locator('.canvas-host').boundingBox()
  if (!box) throw new Error('canvas host not found')
  const ox = Math.floor(left)
  const oy = Math.floor(top)
  const w = Math.max(1, Math.ceil(left + width) - ox)
  const h = Math.max(1, Math.ceil(top + height) - oy)
  const shot = await pagePixels(page, box.x + ox, box.y + oy, w, h, { backdrop: BOARD_BACKDROP })
  return makeReaders(shot, box, ox, oy)
}

/**
 * Captures a static canvas region in two screenshots (under `BOARD_BACKDROP` and `OTHER_BACKDROP`),
 * returning in-memory `painted`, `pixel` and `subRect` samplers matching `paintedAt`, `screenPixel`
 * and `screenPixels` bit-for-bit.
 */
export async function captureRegion(page: Page, left: number, top: number, width: number, height: number): Promise<CapturedRegion> {
  const box = await page.locator('.canvas-host').boundingBox()
  if (!box) throw new Error('canvas host not found')
  const ox = Math.floor(left)
  const oy = Math.floor(top)
  const w = Math.max(1, Math.ceil(left + width) - ox)
  const h = Math.max(1, Math.ceil(top + height) - oy)
  const shotA = await pagePixels(page, box.x + ox, box.y + oy, w, h, { backdrop: BOARD_BACKDROP })
  const shotB = await pagePixels(page, box.x + ox, box.y + oy, w, h, { backdrop: OTHER_BACKDROP })
  const shotOriginX = Math.round(box.x + ox)
  const shotOriginY = Math.round(box.y + oy)
  const same = (d: Uint8Array, i: number, c: readonly number[]) => d[i] === c[0] && d[i + 1] === c[1] && d[i + 2] === c[2]
  return {
    ...makeReaders(shotA, box, ox, oy),
    painted(x: number, y: number): boolean {
      const px = Math.round(box.x + Math.round(x)) - shotOriginX
      const py = Math.round(box.y + Math.round(y)) - shotOriginY
      if (px < 0 || py < 0 || px >= shotA.width || py >= shotA.height) {
        throw new Error(`paintedRegion: (${x}, ${y}) outside [${ox}, ${ox + shotA.width}) x [${oy}, ${oy + shotA.height})`)
      }
      const i = (py * shotA.width + px) * 4
      return !(same(shotA.data, i, BOARD_BACKDROP) && same(shotB.data, i, OTHER_BACKDROP))
    },
  }
}

/**
 * Captures a static canvas region in two screenshots total and returns an in-memory `(x, y) => boolean`
 * sampler matching `paintedAt` bit-for-bit.
 */
export async function paintedRegion(page: Page, left: number, top: number, width: number, height: number): Promise<(x: number, y: number) => boolean> {
  return (await captureRegion(page, left, top, width, height)).painted
}
