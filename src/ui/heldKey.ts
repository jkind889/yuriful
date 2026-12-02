import { useCallback, useEffect, useRef } from 'react'

/**
 * For a field that hands the keyboard to the text being edited on the press of Enter or Esc (the
 * Font size field, the link picker): the repeats of that same key while it is still held are
 * dropped, wherever they would land. Without this, a held Enter adds line breaks to the text that
 * just got the keyboard back (replacing whatever is highlighted there), and a held Esc leaves the
 * edit. The returned function names the key that is leaving. It is forgotten when that key is let
 * go, when any other key is pressed and when the window loses focus, so a key typed before Enter
 * is let go, and a later Enter held in the text, arrive as usual.
 */
export function useHeldKeyGuard(): (key: string) => void {
  const leaving = useRef<string | null>(null)
  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      if (leaving.current === null) return
      if (e.repeat && e.key === leaving.current) {
        e.preventDefault()
        e.stopImmediatePropagation()
      } else leaving.current = null
    }
    const onUp = (e: KeyboardEvent) => {
      if (e.key === leaving.current) leaving.current = null
    }
    const clear = () => {
      leaving.current = null
    }
    window.addEventListener('keydown', onDown, true)
    window.addEventListener('keyup', onUp, true)
    window.addEventListener('blur', clear)
    return () => {
      window.removeEventListener('keydown', onDown, true)
      window.removeEventListener('keyup', onUp, true)
      window.removeEventListener('blur', clear)
    }
  }, [])
  return useCallback((key: string) => {
    leaving.current = key
  }, [])
}
