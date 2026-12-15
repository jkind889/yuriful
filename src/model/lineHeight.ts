/**
 * How the editor spaces the lines of a text, in font sizes. The scene layer draws with these (CSS
 * `line-height` of `.yuriful-prose`, see `src/editor/sceneLayer.ts`), and the model needs them where
 * it stands in for a size no browser measured (`src/model/sizes.ts`, rule Z11 of the Slice 4 plan).
 */

/** `lineHeight` of every text box (objects.ts `createObject`). */
export const FABRIC_LINE_HEIGHT = 1.25
/** Fabric's `_fontSizeMult`: a line's own height in font sizes, before the line height. */
export const FONT_SIZE_MULT = 1.13
/** A line's height in font sizes (CSS `line-height` of `.yuriful-prose`). */
export const LINE_PITCH = FABRIC_LINE_HEIGHT * FONT_SIZE_MULT
