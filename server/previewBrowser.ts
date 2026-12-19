import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { Browser, Page } from 'playwright-core'
import type { ExtractVideoRequest, ExtractVideoResult, RenderDraftRequest, RenderDraftResult, RenderProposalRequest, RenderProposalResult, RenderTargetRequest, RenderTargetResult } from '../src/render/protocol.ts'

export interface PreviewRenderer {
  extractVideo(req: ExtractVideoRequest): Promise<ExtractVideoResult>
  renderDraft(req: RenderDraftRequest): Promise<RenderDraftResult>
  renderProposal(req: RenderProposalRequest): Promise<RenderProposalResult>
  renderTarget(req: RenderTargetRequest): Promise<RenderTargetResult>
  close(): Promise<void>
}

export const NO_BROWSER = 'Yuriful needs Google Chrome, Microsoft Edge or Playwright Chromium installed to draw previews.'
export const BROWSER_FAILED = 'Yuriful could not draw the preview. Try again.'
export const previewUnavailable = (error: string) => error === NO_BROWSER || error === BROWSER_FAILED

// Keep Playwright out of server startup and the agent process.
const require = createRequire(import.meta.url)
const chromium = () => (require('playwright-core') as typeof import('playwright-core')).chromium

function installedBrowsers(): string[] {
  if (process.platform === 'win32') {
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter((p): p is string => !!p)
    return [
      ...roots.map(root => path.join(root, 'Google/Chrome/Application/chrome.exe')),
      ...roots.map(root => path.join(root, 'Microsoft/Edge/Application/msedge.exe')),
    ]
  }
  if (process.platform === 'darwin') {
    const roots = ['/Applications', path.join(process.env.HOME ?? '/', 'Applications')]
    return ['Google Chrome', 'Microsoft Edge'].flatMap(name => roots.map(root => path.join(root, name + '.app/Contents/MacOS', name)))
  }
  return [
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome',
    '/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable', '/opt/microsoft/msedge/msedge',
  ]
}

export function* previewBrowserCandidates(exists: (file: string) => boolean = fs.existsSync, bundled = () => chromium().executablePath()): Generator<string> {
  const override = process.env.YURIFUL_PREVIEW_BROWSER
  if (override) {
    if (override !== 'none' && exists(override)) yield override
    return
  }
  const seen = new Set<string>()
  for (const file of installedBrowsers()) {
    if (!seen.has(file) && exists(file)) {
      seen.add(file)
      yield file
    }
  }
  try {
    const file = bundled()
    if (file && !seen.has(file) && exists(file)) yield file
  } catch {
    /* Playwright Chromium may not be installed. */
  }
}

export function findPreviewBrowser(exists: (file: string) => boolean = fs.existsSync, bundled = () => chromium().executablePath()): string | null {
  for (const file of previewBrowserCandidates(exists, bundled)) return file
  return null
}

interface PreviewOptions {
  pageUrl: () => string
  token: string
  idleMs?: number
  launch?: (executablePath: string) => Promise<Browser>
  candidates?: () => Iterable<string>
}

// The vault handles shutdown signals and waits for pending saves.
async function launchBrowser(executablePath: string) {
  return chromium().launch({ executablePath, headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false })
}

/** One queue owns the page, including closing an idle instance before starting another. */
export function createPreviewBrowser({ pageUrl, token, idleMs = 3 * 60_000, launch = launchBrowser, candidates = () => previewBrowserCandidates() }: PreviewOptions): PreviewRenderer {
  let browser: Browser | undefined
  let page: Page | undefined
  let idle: NodeJS.Timeout | undefined
  let queue = Promise.resolve()
  let pending = 0
  let stopped = false

  async function release() {
    const old = browser
    browser = undefined
    page = undefined
    await old?.close().catch(() => {})
  }

  async function open(): Promise<Page | null> {
    if (page && !page.isClosed() && browser?.isConnected()) return page
    await release()
    if (stopped) return null
    for (const executable of candidates()) {
      if (stopped) return null
      browser = await launch(executable).catch(() => undefined)
      if (browser) break
    }
    if (!browser) return null
    if (stopped) {
      await release()
      return null
    }
    const url = pageUrl()
    const origin = new URL(url).origin
    const fresh = await browser.newPage({ extraHTTPHeaders: { Authorization: `Bearer ${token}` }, serviceWorkers: 'block' })
    // The bearer token belongs to this vault only; allow local data:/blob: decodes used for cards and draft images.
    await fresh.route('**/*', route => {
      const parsed = new URL(route.request().url())
      return parsed.protocol === 'data:' || parsed.protocol === 'blob:' || parsed.origin === origin ? route.continue() : route.abort()
    })
    fresh.on('crash', () => { if (page === fresh) page = undefined })
    await fresh.goto(url)
    await fresh.waitForFunction(() => !!window.__yurifulPreview, undefined, { timeout: 10_000 })
    page = fresh
    return fresh
  }

  function render<T extends ExtractVideoResult | RenderDraftResult | RenderProposalResult | RenderTargetResult>(draw: (page: Page) => Promise<T>) {
    clearTimeout(idle)
    pending++
    const result = queue.then(async () => {
      let timeout: NodeJS.Timeout | undefined
      try {
        if (stopped) return { ok: false, error: BROWSER_FAILED } as const
        const current = await open()
        if (!current) return { ok: false, error: NO_BROWSER } as const
        // A stuck page must not block every later request.
        const deadline = new Promise<never>((_, reject) => { timeout = setTimeout(reject, 60_000).unref() })
        return await Promise.race([draw(current), deadline])
      } catch {
        await release()
        return { ok: false, error: BROWSER_FAILED } as const
      } finally {
        clearTimeout(timeout)
        if (--pending === 0 && !stopped && browser) {
          idle = setTimeout(() => { queue = queue.then(release) }, idleMs).unref()
        }
      }
    })
    queue = result.then(() => {})
    return result
  }

  return {
    extractVideo: req => render(p => p.evaluate(input => window.__yurifulPreview!.extractVideo(input), req)),
    renderDraft: req => render(p => p.evaluate(input => window.__yurifulPreview!.renderDraft(input), req)),
    renderProposal: req => render(p => p.evaluate(input => window.__yurifulPreview!.renderProposal(input), req)),
    renderTarget: req => render(p => p.evaluate(input => window.__yurifulPreview!.renderTarget(input), req)),
    async close() {
      stopped = true
      clearTimeout(idle)
      await Promise.all([release(), queue])
    },
  }
}
