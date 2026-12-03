/**
 * Leaving the page settles a field being typed in (rules L1 to L3 of the 2c review round). The board
 * title, a frame's name and the font size each take or drop what was typed when they lose focus. A
 * page that is closed, reloaded or hidden takes the focus from no field, so what was typed there was
 * never taken. Each of those fields carries `SETTLE_ON_LEAVE`; as the page is left, the editor calls
 * `settleFocusedField` before it asks whether anything is unsaved, and the focused one is blurred:
 * its own blur handler settles it, exactly as clicking elsewhere would.
 */
export const SETTLE_ON_LEAVE = 'data-settle-on-leave'

/** Blurs the focused field that settles on leave, if one is focused. */
export function settleFocusedField(doc: Document = document): void {
  const el = doc.activeElement
  if (el instanceof HTMLElement && el.hasAttribute(SETTLE_ON_LEAVE)) el.blur()
}
