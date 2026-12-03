/**
 * What the `vault` command serves in place of Vite's own browser client (`/@vite/client`) while hot
 * reload is off (`HOT_RELOAD` in `command.ts`). Vite's client keeps a live link to the server and
 * reloads the page when the server comes back after a stop, which would cut across rule 29 (the
 * tab saves by itself when Yuriful is back). This one opens no link at all, so the page never
 * reloads by itself and the console stays quiet.
 *
 * It gives the modules Vite writes what they import from the client: `updateStyle` and
 * `removeStyle` put each stylesheet in the page, as Vite's do; `createHotContext` answers every
 * hot-update call and does nothing; `injectQuery` is Vite's own; `ErrorOverlay` shows the message
 * of a file that failed to load.
 */
export const VITE_CLIENT_PATH = '/@vite/client'

export const QUIET_CLIENT = `// Yuriful in a vault: no live link to the server, so the page never reloads by itself.
const sheets = new Map()
let lastInserted
export function updateStyle(id, content) {
  let style = sheets.get(id)
  if (!style) {
    style = document.createElement('style')
    style.setAttribute('type', 'text/css')
    style.setAttribute('data-vite-dev-id', id)
    style.textContent = content
    if (!lastInserted) {
      document.head.appendChild(style)
      setTimeout(() => { lastInserted = undefined }, 0)
    } else lastInserted.insertAdjacentElement('afterend', style)
    lastInserted = style
    sheets.set(id, style)
  } else if (style.textContent !== content) style.textContent = content
}
export function removeStyle(id) {
  const style = sheets.get(id)
  if (style) {
    style.remove()
    sheets.delete(id)
  }
}
const dataOf = new Map()
export function createHotContext(ownerPath) {
  if (!dataOf.has(ownerPath)) dataOf.set(ownerPath, {})
  const none = () => {}
  return {
    get data() { return dataOf.get(ownerPath) },
    accept: none, acceptExports: none, dispose: none, prune: none, decline: none,
    invalidate: none, on: none, off: none, send: none,
  }
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url
  const pathname = url.replace(/[?#].*$/, '')
  const { search, hash } = new URL(url, 'http://vite.dev')
  return pathname + '?' + queryToInject + (search ? '&' + search.slice(1) : '') + (hash || '')
}
export class ErrorOverlay extends HTMLElement {
  constructor(err) {
    super()
    this.style.cssText = 'position:fixed;inset:0;z-index:99999;margin:0;padding:24px;overflow:auto;background:#fff;color:#900;font:13px/1.5 monospace;white-space:pre-wrap'
    this.textContent = (err && (err.message + (err.frame ? '\\n\\n' + err.frame : ''))) || 'A file could not be loaded.'
  }
}
if (!customElements.get('yuriful-error-overlay')) customElements.define('yuriful-error-overlay', ErrorOverlay)
`
