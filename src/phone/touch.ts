import { Gestures } from './gestures.ts'
import type { Finger, GestureAction } from './gestures.ts'

const TYPES: Record<string, Finger['type']> = { pointerdown: 'down', pointermove: 'move', pointerup: 'up', pointercancel: 'cancel' }

/**
 * Feeds the fingers on `board` to `Gestures`, and keeps the page itself still while they are on `view` (the
 * board and its bars): Safari on a phone ignores `user-scalable=no`, and zooms and drags the page unless its
 * own `gesturestart` and `touchmove` are refused too. Gives back how to stop.
 */
export function followFingers(view: HTMLElement, board: HTMLElement, act: (actions: GestureAction[]) => void): () => void {
  const gestures = new Gestures()
  const undo: Array<() => void> = []
  const listen = (target: EventTarget, type: string, then: (e: Event) => void) => {
    target.addEventListener(type, then, { passive: false })
    undo.push(() => target.removeEventListener(type, then))
  }
  const feed = (e: Event) => {
    const p = e as PointerEvent
    if (p.type === 'pointerdown') {
      if (p.pointerType === 'mouse' && p.button !== 0) return
      board.setPointerCapture(p.pointerId) // a finger that slides over a bar still moves the board
    }
    const box = board.getBoundingClientRect()
    const actions = gestures.feed({ type: TYPES[p.type]!, id: p.pointerId, x: p.clientX - box.left, y: p.clientY - box.top, t: p.timeStamp })
    if (actions.length > 0) act(actions)
  }
  for (const type of Object.keys(TYPES)) listen(board, type, feed)
  const refuse = (e: Event) => {
    if (e.cancelable) e.preventDefault()
  }
  listen(view, 'touchmove', refuse)
  listen(board, 'contextmenu', refuse)
  for (const type of ['gesturestart', 'gesturechange', 'gestureend']) listen(document, type, refuse)
  // A phone that is locked or switched to another app lets go of every finger without a word.
  listen(document, 'visibilitychange', () => {
    if (document.visibilityState === 'hidden') act(gestures.reset())
  })
  return () => undo.forEach((stop) => stop())
}
