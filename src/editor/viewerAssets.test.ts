import { describe, expect, it } from 'vitest'
import { imageFileName } from '../model/vaultNames.ts'
import { VIEWER_LONGEST, drawnSize } from './viewerAssets.ts'

describe('the pictures of a board that is only looked at', () => {
  it('draws a large one from a smaller copy of the same shape, and no small one', () => {
    expect(drawnSize(4000, 3000)).toEqual({ width: VIEWER_LONGEST, height: 960 })
    expect(drawnSize(1000, 5000)).toEqual({ width: 256, height: VIEWER_LONGEST })
    expect(drawnSize(640, 480)).toEqual({ width: 640, height: 480 })
    expect(drawnSize(20_000, 2)).toEqual({ width: VIEWER_LONGEST, height: 1 })
  })

  it('keeps enough of a picture to name its file, though not its type', () => {
    const asset = { id: 'a1', name: 'Harbour light.jpg', bytes: new ArrayBuffer(0) }
    expect(imageFileName({ ...asset, type: '' })).toBe(imageFileName({ ...asset, type: 'image/jpeg' }))
  })
})
