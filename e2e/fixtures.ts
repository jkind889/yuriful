import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test as base } from '@playwright/test'
import type { Browser, BrowserContext, BrowserContextOptions, CDPSession, Dialog, Page, TestDetails, TestInfo } from '@playwright/test'
import { otherBoardsPlaces } from '../src/persistence/testing/otherBoardsShape.ts'
import { closeWorkerVaultServer, drainExtraVaultOrigins, getWorkerVaultOrigin } from './fastVaultServer.ts'

export { expect }

const BARE_NEW_TEXT_KEY = 'yuriful:test:bare-new-text'
const WARMED_VIEWPORT = { width: 1280, height: 800 } as const
const MAX_TESTS_PER_CONTEXT = 50
const MAX_TESTS_PER_PAGE = 25
const MAX_NAVS_PER_PAGE = 30
const STORAGE_TYPES =
  'indexeddb,local_storage,cache_storage,service_workers,websql,file_systems,storage_buckets'

interface DisposableLike {
  dispose(): Promise<void>
}

interface PageSession {
  disposables: DisposableLike[]
  listeners: Array<[string | symbol, (...args: unknown[]) => void]>
  viewportDirty: boolean
  mediaDirty: boolean
  mouseDown: Set<'left' | 'right' | 'middle'>
  keysDown: Set<string>
  needsPageRecycle: boolean
  closedByTest: boolean
}

interface WarmedState {
  browser: Browser
  baseURL: string | undefined
  context: BrowserContext
  page: Page
  cdp: CDPSession
  visitedOrigins: Set<string>
  navCount: number
  pageUseCount: number
  contextUseCount: number
  needsReset: boolean
  needsContextRecycle: boolean
  inUse: boolean
  ownerTestId: string | null
  activeSession: PageSession | null
  primaryPageHandedOut: boolean
}

interface WarmedLease {
  context: BrowserContext
  acquirePrimaryPage(bareNewTextOrigin: string | null): Promise<Page>
  markContextDirty(): void
  release(recycle?: boolean): Promise<void>
}

interface WarmedWorkerConfig {
  options: BrowserContextOptions
  baseURL: string | undefined
  projectLocale: BrowserContextOptions['locale']
  projectColorScheme: BrowserContextOptions['colorScheme']
}

let warmedState: WarmedState | null = null
let workerConfig: WarmedWorkerConfig | null = null

function currentTestInfo(): TestInfo | null {
  try {
    return base.info()
  } catch {
    return null
  }
}

function didCurrentTestFail(info: TestInfo | null): boolean {
  if (!info) return false
  return info.status !== undefined && info.status !== info.expectedStatus
}

type StorageStateKind = 'unset' | 'default-bare' | 'empty' | 'custom'

function classifyStorageState(storageState: unknown, baseURL: string | undefined): StorageStateKind {
  if (storageState === undefined) return 'unset'
  if (typeof storageState !== 'object' || storageState === null) return 'custom'
  const state = storageState as {
    cookies?: unknown[]
    origins?: Array<{ origin?: string; localStorage?: Array<{ name?: string; value?: string }> }>
  }
  if ((state.cookies?.length ?? 0) > 0) return 'custom'
  const origins = state.origins ?? []
  if (origins.length === 0) return 'empty'
  if (origins.length === 1) {
    const entry = origins[0]!
    const ls = entry.localStorage ?? []
    if (entry.origin === baseURL && ls.length === 1 && ls[0]?.name === BARE_NEW_TEXT_KEY && ls[0]?.value === '1') {
      return 'default-bare'
    }
  }
  return 'custom'
}

function defaultWarmedOptions(baseURL?: string): BrowserContextOptions {
  if (workerConfig) {
    return baseURL !== undefined && baseURL !== workerConfig.baseURL
      ? { ...workerConfig.options, baseURL }
      : workerConfig.options
  }
  const infoBaseURL = baseURL ?? currentTestInfo()?.project.use.baseURL
  return {
    viewport: WARMED_VIEWPORT,
    ...(infoBaseURL !== undefined ? { baseURL: infoBaseURL } : {}),
  }
}

function newPageSession(): PageSession {
  return {
    disposables: [],
    listeners: [],
    viewportDirty: false,
    mediaDirty: false,
    mouseDown: new Set(),
    keysDown: new Set(),
    needsPageRecycle: false,
    closedByTest: false,
  }
}

const trackedOriginPages = new WeakSet<Page>()

function recordOrigin(url: string, visitedOrigins: Set<string>): void {
  try {
    const u = new URL(url)
    if (u.protocol === 'http:' || u.protocol === 'https:') visitedOrigins.add(u.origin)
  } catch {
    /* about:blank or non-URL */
  }
}

function trackPageOrigins(page: Page, visitedOrigins: Set<string>): void {
  recordOrigin(page.url(), visitedOrigins)
  if (trackedOriginPages.has(page)) return
  trackedOriginPages.add(page)
  page.on('framenavigated', (frame) => {
    recordOrigin(frame.url(), visitedOrigins)
  })
}

async function attachWarmPage(
  context: BrowserContext,
  visitedOrigins: Set<string>,
): Promise<{
  page: Page
  cdp: CDPSession
}> {
  const page = await context.newPage()
  trackPageOrigins(page, visitedOrigins)
  const cdp = await context.newCDPSession(page)
  await cdp.send('DOMStorage.enable').catch(() => {})
  return { page, cdp }
}

async function destroyWarmedState(state: WarmedState | null = warmedState): Promise<void> {
  if (!state) return
  if (warmedState === state) warmedState = null
  state.inUse = false
  state.ownerTestId = null
  state.activeSession = null
  state.primaryPageHandedOut = false
  // Close context first so Playwright's willCloseBrowserContext captures failure screenshots
  // before pages or the CDP session are torn down.
  await state.context.close().catch(() => {})
  await state.cdp.detach().catch(() => {})
}

async function createWarmedState(browser: Browser, options: BrowserContextOptions): Promise<WarmedState> {
  const context = await browser.newContext({ ...options, viewport: WARMED_VIEWPORT })
  const visitedOrigins = new Set<string>()
  context.on('page', (p) => trackPageOrigins(p, visitedOrigins))
  let page: Page
  let cdp: CDPSession
  try {
    const attached = await attachWarmPage(context, visitedOrigins)
    page = attached.page
    cdp = attached.cdp
  } catch (err) {
    await context.close().catch(() => {})
    throw err
  }
  const state: WarmedState = {
    browser,
    baseURL: options.baseURL,
    context,
    page,
    cdp,
    visitedOrigins,
    navCount: 0,
    pageUseCount: 0,
    contextUseCount: 0,
    needsReset: false,
    needsContextRecycle: false,
    inUse: false,
    ownerTestId: null,
    activeSession: null,
    primaryPageHandedOut: false,
  }
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) state.navCount += 1
  })
  browser.once('disconnected', () => {
    if (warmedState === state) warmedState = null
  })
  return state
}

async function replaceWarmPage(state: WarmedState): Promise<boolean> {
  try {
    await state.cdp.detach().catch(() => {})
    if (!state.page.isClosed()) {
      await state.page.close({ runBeforeUnload: false }).catch(() => {})
    }
    const attached = await attachWarmPage(state.context, state.visitedOrigins)
    state.page = attached.page
    state.cdp = attached.cdp
    state.navCount = 0
    state.pageUseCount = 0
    state.page.on('framenavigated', (frame) => {
      if (frame === state.page.mainFrame()) state.navCount += 1
    })
    return true
  } catch {
    return false
  }
}

async function resetWarmedContext(state: WarmedState, baseURL?: string): Promise<boolean> {
  const session = state.activeSession
  state.activeSession = null
  state.primaryPageHandedOut = false

  try {
    // Record current origins of all open pages before closing secondary tabs (multi-tab / popup tests).
    for (const p of state.context.pages()) {
      recordOrigin(p.url(), state.visitedOrigins)
      if (p !== state.page && !p.isClosed()) {
        await p.close({ runBeforeUnload: false })
      }
    }

    const origins = new Set<string>(state.visitedOrigins)
    state.visitedOrigins.clear()
    const resolvedBase = baseURL ?? state.baseURL ?? currentTestInfo()?.project.use.baseURL
    if (resolvedBase) {
      try {
        origins.add(new URL(resolvedBase).origin)
      } catch {
        /* ignore malformed baseURL */
      }
    }
    const workerVaultOrigin = getWorkerVaultOrigin()
    if (workerVaultOrigin) origins.add(workerVaultOrigin)
    for (const extra of drainExtraVaultOrigins()) origins.add(extra)

    await state.context.unrouteAll({ behavior: 'ignoreErrors' })
    await state.context.clearCookies()
    await state.context.clearPermissions()

    const mustRecyclePage =
      state.page.isClosed() ||
      (session?.closedByTest ?? false) ||
      (session?.needsPageRecycle ?? false) ||
      state.pageUseCount >= MAX_TESTS_PER_PAGE ||
      state.navCount >= MAX_NAVS_PER_PAGE

    if (mustRecyclePage) {
      const ok = await replaceWarmPage(state)
      if (!ok) return false
    } else {
      // Remove only the test's own listeners (never Playwright's or our own framenavigated listener).
      if (session) {
        for (const [event, fn] of session.listeners) {
          state.page.removeListener(event as Parameters<Page['removeListener']>[0], fn as never)
        }
        for (const d of session.disposables) {
          await d.dispose().catch(() => {})
        }
        for (const btn of session.mouseDown) {
          await state.page.mouse.up({ button: btn }).catch(() => {})
        }
        for (const key of session.keysDown) {
          await state.page.keyboard.up(key).catch(() => {})
        }
      }
      await state.page.unrouteAll({ behavior: 'ignoreErrors' })

      // Navigate the hot renderer tab to about:blank (keeping the OS renderer process & V8/HTTP caches alive
      // while tearing down DOM, Fabric canvas, WebSockets, IDB handles, and timers).
      let replaced = false
      if (state.page.url() !== 'about:blank') {
        const acceptDialog = (d: Dialog) => {
          void d.accept().catch(() => {})
        }
        state.page.on('dialog', acceptDialog)
        try {
          await state.page.goto('about:blank', { waitUntil: 'load', timeout: 5000 })
        } catch {
          const ok = await replaceWarmPage(state)
          if (!ok) return false
          replaced = true
        } finally {
          state.page.off('dialog', acceptDialog)
        }
      }

      if (!replaced) {
        await state.page.evaluate(() => {
          window.name = ''
        }).catch(() => {})
        await state.cdp.send('Page.resetNavigationHistory').catch(() => {})

        if (session?.viewportDirty) {
          await state.page.setViewportSize(WARMED_VIEWPORT)
        }
        if (session?.mediaDirty) {
          await state.page.emulateMedia({ colorScheme: null, reducedMotion: null, forcedColors: null, contrast: null })
        }
      }
    }

    // Clear origin-scoped storage + sessionStorage without ever calling Network.clearBrowserCache,
    // keeping Chromium's HTTP and V8 bytecode caches hot across tests.
    for (const origin of origins) {
      await state.cdp
        .send('DOMStorage.clear', { storageId: { securityOrigin: origin, isLocalStorage: false } })
        .catch(() => {})
      await state.cdp.send('Storage.clearDataForOrigin', {
        origin,
        storageTypes: STORAGE_TYPES,
      })
    }
    return true
  } catch {
    return false
  }
}

async function installBareNewText(page: Page, expectedOrigin: string, session?: PageSession): Promise<void> {
  const disp = (await page.addInitScript(
    ({ origin, key }) => {
      try {
        if (location.origin === origin && localStorage.getItem(key) === null) {
          localStorage.setItem(key, '1')
        }
      } catch {
        /* storage unavailable or disabled by test */
      }
    },
    { origin: expectedOrigin, key: BARE_NEW_TEXT_KEY },
  )) as unknown as DisposableLike | undefined
  if (session && disp && typeof disp.dispose === 'function') {
    session.disposables.push(disp)
  }
}

function createProxiedPage(page: Page, session: PageSession): Page {
  const mouseProxy = new Proxy(page.mouse, {
    get(mObj, mProp) {
      if (mProp === 'down') {
        return async (opts?: Parameters<Page['mouse']['down']>[0]) => {
          session.mouseDown.add(opts?.button ?? 'left')
          return mObj.down(opts)
        }
      }
      if (mProp === 'up') {
        return async (opts?: Parameters<Page['mouse']['up']>[0]) => {
          session.mouseDown.delete(opts?.button ?? 'left')
          return mObj.up(opts)
        }
      }
      const val = Reflect.get(mObj, mProp, mObj)
      return typeof val === 'function' ? val.bind(mObj) : val
    },
  })

  const keyboardProxy = new Proxy(page.keyboard, {
    get(kObj, kProp) {
      if (kProp === 'down') {
        return async (key: string) => {
          session.keysDown.add(key)
          return kObj.down(key)
        }
      }
      if (kProp === 'up') {
        return async (key: string) => {
          session.keysDown.delete(key)
          return kObj.up(key)
        }
      }
      const val = Reflect.get(kObj, kProp, kObj)
      return typeof val === 'function' ? val.bind(kObj) : val
    },
  })

  return new Proxy(page, {
    get(obj, prop, receiver) {
      if (prop === 'mouse') return mouseProxy
      if (prop === 'keyboard') return keyboardProxy
      if (prop === 'addInitScript') {
        return async (...args: Parameters<Page['addInitScript']>) => {
          const disp = (await obj.addInitScript(...args)) as unknown as DisposableLike | undefined
          if (disp && typeof disp.dispose === 'function') session.disposables.push(disp)
          else session.needsPageRecycle = true
          return disp
        }
      }
      if (prop === 'on' || prop === 'once' || prop === 'addListener' || prop === 'prependListener') {
        return (event: string | symbol, listener: (...args: unknown[]) => void) => {
          session.listeners.push([event, listener])
          ;(obj[prop] as (e: string | symbol, l: (...args: unknown[]) => void) => unknown)(event, listener)
          return receiver
        }
      }
      if (prop === 'off' || prop === 'removeListener') {
        return (event: string | symbol, listener: (...args: unknown[]) => void) => {
          const idx = session.listeners.findIndex(([e, fn]) => e === event && fn === listener)
          if (idx >= 0) session.listeners.splice(idx, 1)
          ;(obj[prop] as (e: string | symbol, l: (...args: unknown[]) => void) => unknown)(event, listener)
          return receiver
        }
      }
      if (prop === 'setViewportSize') {
        return async (size: Parameters<Page['setViewportSize']>[0]) => {
          session.viewportDirty = true
          return obj.setViewportSize(size)
        }
      }
      if (prop === 'emulateMedia') {
        return async (opts?: Parameters<Page['emulateMedia']>[0]) => {
          session.mediaDirty = true
          return obj.emulateMedia(opts)
        }
      }
      if (
        prop === 'exposeFunction' ||
        prop === 'exposeBinding' ||
        prop === 'addLocatorHandler' ||
        prop === 'setExtraHTTPHeaders'
      ) {
        return (...args: unknown[]) => {
          session.needsPageRecycle = true
          return (obj[prop] as (...a: unknown[]) => unknown)(...args)
        }
      }
      if (prop === 'close') {
        return async (...args: Parameters<Page['close']>) => {
          session.closedByTest = true
          return obj.close(...args)
        }
      }
      const value = Reflect.get(obj, prop, obj)
      if (typeof value === 'function') return value.bind(obj)
      return value === obj ? receiver : value
    },
  })
}

function createLeasedContextProxy(
  lease: WarmedLease,
  onClose: () => Promise<void>,
  bareNewTextOrigin: string | null,
): BrowserContext {
  const target = lease.context
  let usedPrimary = false
  return new Proxy(target, {
    get(obj, prop, receiver) {
      if (prop === 'close' || prop === Symbol.asyncDispose) {
        return () => onClose()
      }
      if (prop === 'newPage') {
        return async (...args: Parameters<BrowserContext['newPage']>) => {
          if (!usedPrimary && args.length === 0) {
            usedPrimary = true
            return lease.acquirePrimaryPage(bareNewTextOrigin)
          }
          const page = await obj.newPage(...args)
          if (bareNewTextOrigin !== null) await installBareNewText(page, bareNewTextOrigin)
          return page
        }
      }
      if (
        prop === 'addInitScript' ||
        prop === 'exposeFunction' ||
        prop === 'exposeBinding' ||
        prop === 'setExtraHTTPHeaders' ||
        prop === 'setOffline' ||
        prop === 'setGeolocation'
      ) {
        return (...args: unknown[]) => {
          lease.markContextDirty()
          return (obj[prop] as (...a: unknown[]) => unknown)(...args)
        }
      }
      const value = Reflect.get(obj, prop, obj)
      if (typeof value === 'function') return value.bind(obj)
      return value === obj ? receiver : value
    },
  })
}

async function acquireWarmedLease(
  browser: Browser,
  options: BrowserContextOptions,
  baseURL?: string,
): Promise<WarmedLease | null> {
  const info = currentTestInfo()
  const testId = info?.testId ?? null

  if (warmedState) {
    if (warmedState.inUse) {
      // Another active profile in this same test holds the warmed context: caller falls back to browser.newContext().
      if (warmedState.ownerTestId === testId && testId !== null) return null
      // Previous test leaked its lease without releasing: recycle cleanly.
      await destroyWarmedState(warmedState)
    } else if (
      warmedState.browser !== browser ||
      warmedState.baseURL !== options.baseURL ||
      warmedState.needsContextRecycle ||
      warmedState.contextUseCount >= MAX_TESTS_PER_CONTEXT ||
      !browser.isConnected()
    ) {
      await destroyWarmedState(warmedState)
    } else if (warmedState.needsReset) {
      const clean = await resetWarmedContext(warmedState, baseURL)
      if (!clean) await destroyWarmedState(warmedState)
      else warmedState.needsReset = false
    }
  }

  if (!warmedState) {
    warmedState = await createWarmedState(browser, options)
  }

  const state = warmedState
  state.inUse = true
  state.needsReset = true
  state.ownerTestId = testId
  state.contextUseCount += 1
  state.primaryPageHandedOut = false

  let released = false
  return {
    context: state.context,
    async acquirePrimaryPage(bareNewTextOrigin: string | null) {
      if (state.primaryPageHandedOut || state.page.isClosed()) {
        const extra = await state.context.newPage()
        if (bareNewTextOrigin !== null) await installBareNewText(extra, bareNewTextOrigin)
        return extra
      }
      state.primaryPageHandedOut = true
      state.pageUseCount += 1
      const session = newPageSession()
      state.activeSession = session
      if (bareNewTextOrigin !== null) {
        await installBareNewText(state.page, bareNewTextOrigin, session)
      }
      return createProxiedPage(state.page, session)
    },
    markContextDirty() {
      state.needsContextRecycle = true
    },
    async release(recycle = false) {
      if (released) return
      released = true
      if (warmedState !== state) return
      state.inUse = false
      state.ownerTestId = null
      if (recycle || state.needsContextRecycle || state.contextUseCount >= MAX_TESTS_PER_CONTEXT) {
        await destroyWarmedState(state)
        return
      }
      const clean = await resetWarmedContext(state, baseURL)
      if (!clean) await destroyWarmedState(state)
      else state.needsReset = false
    },
  }
}

/**
 * Leases the worker's warmed `BrowserContext` (with hot reused primary `Page`) for a single-context
 * test helper and guarantees zero-leak storage/page reset (or context recycling on error) when `run`
 * completes. Falls back to a fresh `browser.newContext()` if the warmed context is already in use by
 * another concurrent profile in the same test.
 */
export async function withWarmedContext<T>(
  browser: Browser,
  run: (context: BrowserContext) => Promise<T>,
  opts: { baseURL?: string; contextOptions?: BrowserContextOptions } = {},
): Promise<T> {
  const options = opts.contextOptions ?? defaultWarmedOptions(opts.baseURL)
  const lease = await acquireWarmedLease(browser, options, opts.baseURL)
  if (!lease) {
    const fresh = await browser.newContext({ ...options, viewport: WARMED_VIEWPORT })
    try {
      return await run(fresh)
    } finally {
      await fresh.close().catch(() => {})
    }
  }
  let threw = false
  const proxied = createLeasedContextProxy(
    lease,
    () => lease.release(threw || didCurrentTestFail(currentTestInfo())),
    null,
  )
  try {
    return await run(proxied)
  } catch (err) {
    threw = true
    throw err
  } finally {
    await lease.release(threw || didCurrentTestFail(currentTestInfo()))
  }
}

/** Alias for `withWarmedContext` (prefer `withWarmedContext` so `react-hooks/rules-of-hooks` stays quiet). */
export const useWarmedContext = withWarmedContext

/**
 * Acquires the worker's warmed `BrowserContext` wrapped so `context.close()` resets and releases
 * the lease instead of closing the underlying context, and the first `context.newPage()` reuses
 * the worker's hot renderer tab. Returns `null` if the warmed context is already leased by another
 * concurrent profile in this test (caller should use `browser.newContext()`).
 */
export async function acquireWarmedContext(
  browser: Browser,
  opts: { baseURL?: string; bareNewText?: boolean } = {},
): Promise<BrowserContext | null> {
  const options = defaultWarmedOptions(opts.baseURL)
  const lease = await acquireWarmedLease(browser, options, opts.baseURL)
  if (!lease) return null
  const resolvedBase = opts.baseURL ?? options.baseURL
  const bareOrigin = opts.bareNewText && resolvedBase ? new URL(resolvedBase).origin : null
  return createLeasedContextProxy(
    lease,
    () => lease.release(didCurrentTestFail(currentTestInfo())),
    bareOrigin,
  )
}

interface YurifulTestOptions {
  /** Inject `yuriful:test:bare-new-text` on `baseURL` pages so legacy tests get bare text boxes. */
  bareNewText: boolean
}

interface YurifulWorkerFixtures {
  _warmedContext: WarmedWorkerConfig
}

const extendedTest = base.extend<YurifulTestOptions, YurifulWorkerFixtures>({
  bareNewText: [true, { option: true }],

  _warmedContext: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, provide, workerInfo) => {
      const projectUse = workerInfo.project.use
      const options: BrowserContextOptions = {
        viewport: WARMED_VIEWPORT,
        ...(projectUse.baseURL !== undefined ? { baseURL: projectUse.baseURL } : {}),
        ...(projectUse.userAgent !== undefined ? { userAgent: projectUse.userAgent } : {}),
        ...(projectUse.deviceScaleFactor !== undefined ? { deviceScaleFactor: projectUse.deviceScaleFactor } : {}),
        ...(projectUse.isMobile !== undefined ? { isMobile: projectUse.isMobile } : {}),
        ...(projectUse.hasTouch !== undefined ? { hasTouch: projectUse.hasTouch } : {}),
        ...(projectUse.ignoreHTTPSErrors !== undefined ? { ignoreHTTPSErrors: projectUse.ignoreHTTPSErrors } : {}),
        ...(projectUse.bypassCSP !== undefined ? { bypassCSP: projectUse.bypassCSP } : {}),
        locale: projectUse.locale ?? 'en-US',
        colorScheme: projectUse.colorScheme === undefined ? 'light' : projectUse.colorScheme,
      }
      const config: WarmedWorkerConfig = {
        options,
        baseURL: projectUse.baseURL,
        projectLocale: projectUse.locale,
        projectColorScheme: projectUse.colorScheme,
      }
      workerConfig = config
      try {
        await provide(config)
      } finally {
        workerConfig = null
        await destroyWarmedState()
        await closeWorkerVaultServer().catch(() => {})
      }
    },
    { scope: 'worker', auto: true },
  ],

  context: async (
    {
      browser,
      _warmedContext,
      bareNewText,
      baseURL,
      storageState,
      extraHTTPHeaders,
      offline,
      timezoneId,
      locale,
      colorScheme,
      geolocation,
      viewport,
      httpCredentials,
      permissions,
      userAgent,
      contextOptions,
    },
    provide,
    testInfo,
  ) => {
    const storageKind = classifyStorageState(storageState, baseURL)
    const effectiveBareNewText = bareNewText && storageKind !== 'empty'
    const hasCustomHeaders = extraHTTPHeaders !== undefined && Object.keys(extraHTTPHeaders).length > 0
    const hasCustomViewport =
      viewport === null ||
      (viewport !== undefined && (viewport.width !== WARMED_VIEWPORT.width || viewport.height !== WARMED_VIEWPORT.height))
    const hasCustomContextOptions = contextOptions !== undefined && Object.keys(contextOptions).length > 0

    const canReuse =
      storageKind !== 'custom' &&
      baseURL === _warmedContext.baseURL &&
      !hasCustomHeaders &&
      !offline &&
      timezoneId === undefined &&
      (locale === undefined || locale === (_warmedContext.projectLocale ?? 'en-US')) &&
      (colorScheme === undefined || colorScheme === (_warmedContext.projectColorScheme ?? 'light')) &&
      geolocation === undefined &&
      !hasCustomViewport &&
      httpCredentials === undefined &&
      (!permissions || permissions.length === 0) &&
      (userAgent === undefined || userAgent === _warmedContext.options.userAgent) &&
      !hasCustomContextOptions

    if (canReuse) {
      const lease = await acquireWarmedLease(browser, _warmedContext.options, baseURL)
      if (lease) {
        const bareOrigin = effectiveBareNewText && baseURL ? new URL(baseURL).origin : null
        const proxied = createLeasedContextProxy(
          lease,
          () => lease.release(didCurrentTestFail(testInfo)),
          bareOrigin,
        )
        try {
          await provide(proxied)
        } finally {
          await lease.release(didCurrentTestFail(testInfo))
        }
        return
      }
    }

    const fallbackOptions: BrowserContextOptions = {
      ..._warmedContext.options,
      ...contextOptions,
      ...(baseURL !== undefined ? { baseURL } : {}),
      ...(viewport !== undefined ? { viewport } : {}),
      ...(extraHTTPHeaders !== undefined ? { extraHTTPHeaders } : {}),
      ...(offline !== undefined ? { offline } : {}),
      ...(timezoneId !== undefined ? { timezoneId } : {}),
      ...(locale !== undefined ? { locale } : {}),
      ...(colorScheme !== undefined ? { colorScheme } : {}),
      ...(geolocation !== undefined ? { geolocation } : {}),
      ...(httpCredentials !== undefined ? { httpCredentials } : {}),
      ...(permissions !== undefined ? { permissions } : {}),
      ...(userAgent !== undefined ? { userAgent } : {}),
      ...(storageState !== undefined && !(bareNewText === false && storageKind === 'default-bare')
        ? { storageState }
        : {}),
    }
    const fresh = await browser.newContext(fallbackOptions)
    try {
      await provide(fresh)
    } finally {
      await fresh.close().catch(() => {})
    }
  },

  page: async ({ context }, provide) => {
    const page = await context.newPage()
    await provide(page)
  },
})

const BOARD_ORDER_RE = /@board-order\b/
const FIXTURES_FILE = path.normalize(fileURLToPath(import.meta.url))
const IS_WIN = process.platform === 'win32'
const isFixturesFile = (file: string): boolean => {
  const norm = path.normalize(file)
  return IS_WIN ? norm.toLowerCase() === FIXTURES_FILE.toLowerCase() : norm === FIXTURES_FILE
}

interface TestLocation {
  file: string
  line: number
  column: number
}

interface PlaywrightTestTypeImpl {
  _createTest(
    type: string,
    location: TestLocation,
    title: string,
    fnOrDetails: unknown,
    fn?: unknown,
  ): void
}

function getTestTypeImpl(target: object): PlaywrightTestTypeImpl | null {
  for (const sym of Object.getOwnPropertySymbols(target)) {
    if (sym.description !== 'testType') continue
    const impl = (target as Record<symbol, unknown>)[sym]
    if (impl && typeof impl === 'object' && typeof (impl as PlaywrightTestTypeImpl)._createTest === 'function') {
      return impl as PlaywrightTestTypeImpl
    }
  }
  return null
}

const STACK_LINE_RE = /^\s*at\s+(?:.+?\s+\()?(.*?):(\d+):(\d+)\)?$/

function captureCallerLocation(): TestLocation | null {
  const stack = new Error().stack
  if (!stack) return null
  for (const rawLine of stack.split('\n').slice(1)) {
    const match = STACK_LINE_RE.exec(rawLine)
    if (!match) continue
    const raw = match[1]!
    if (!raw || raw.startsWith('node:')) continue
    const file = raw.startsWith('file://') ? fileURLToPath(raw) : raw
    if (isFixturesFile(file)) continue
    return { file, line: Number(match[2]), column: Number(match[3]) }
  }
  return null
}

interface ParsedTestDeclaration {
  title: string
  details: TestDetails | undefined
  tags: string[]
  hasBoardOrder: boolean
  body: (...args: unknown[]) => unknown
}

function parseTestDeclaration(args: readonly unknown[]): ParsedTestDeclaration | null {
  if (args.length !== 2 && args.length !== 3) return null
  const title = args[0]
  const body = args[args.length - 1]
  if (typeof title !== 'string' || typeof body !== 'function') return null
  let details: TestDetails | undefined
  if (args.length === 3) {
    const raw = args[1]
    if (typeof raw !== 'object' || raw === null) return null
    details = raw as TestDetails
  }
  const tags =
    details?.tag === undefined
      ? []
      : Array.isArray(details.tag)
        ? details.tag
        : [details.tag]
  const hasBoardOrder = BOARD_ORDER_RE.test(title) || tags.some((t) => BOARD_ORDER_RE.test(t))
  return { title, details, tags, hasBoardOrder, body: body as (...args: unknown[]) => unknown }
}

const WRAPPED_TEST_METHODS = new Set<string | symbol>(['only', 'skip', 'fixme', 'fail'])

function wrapBoardOrderTest<T extends typeof extendedTest>(inner: T): T {
  const impl = getTestTypeImpl(inner)

  const register = (
    type: string,
    fallbackFn: (...args: unknown[]) => unknown,
    thisArg: unknown,
    args: unknown[],
  ): unknown => {
    const parsed = parseTestDeclaration(args)
    if (!parsed) return Reflect.apply(fallbackFn, thisArg, args)

    const location = impl ? captureCallerLocation() : null
    const addOne = (title: string, details: TestDetails | undefined, body: (...a: unknown[]) => unknown): unknown => {
      if (impl && location) {
        if (details !== undefined) impl._createTest(type, location, title, details, body)
        else impl._createTest(type, location, title, body)
        return undefined
      }
      return Reflect.apply(fallbackFn, thisArg, details !== undefined ? [title, details, body] : [title, body])
    }

    const res = addOne(parsed.title, parsed.details, parsed.body)
    if (!parsed.hasBoardOrder) return res

    const existingAnnotations = parsed.details?.annotation
    const baseAnnotations =
      existingAnnotations === undefined
        ? []
        : Array.isArray(existingAnnotations)
          ? existingAnnotations
          : [existingAnnotations]
    const siblingTags = parsed.tags.filter((t) => t !== '@smoke')
    for (const place of otherBoardsPlaces(process.env)) {
      const siblingDetails: TestDetails = {
        ...parsed.details,
        annotation: [...baseAnnotations, { type: 'otherBoards', description: place }],
      }
      if (siblingTags.length > 0) siblingDetails.tag = siblingTags
      else delete siblingDetails.tag
      addOne(`${parsed.title} [other boards ${place}]`, siblingDetails, parsed.body)
    }
    return res
  }

  const wrappedCache = new Map<string | symbol, unknown>()

  return new Proxy(inner, {
    apply(target, thisArg, argArray) {
      return register('default', target as unknown as (...args: unknown[]) => unknown, thisArg, argArray)
    },
    get(target, prop, receiver) {
      if (WRAPPED_TEST_METHODS.has(prop)) {
        if (!wrappedCache.has(prop)) {
          const orig: unknown = Reflect.get(target, prop, target)
          if (typeof orig === 'function') {
            const type = String(prop)
            wrappedCache.set(
              prop,
              new Proxy(orig as (...args: unknown[]) => unknown, {
                apply(fnTarget, fnThis, argArray) {
                  return register(type, fnTarget, fnThis === receiver ? target : fnThis, argArray)
                },
              }),
            )
          } else {
            wrappedCache.set(prop, orig)
          }
        }
        return wrappedCache.get(prop)
      }
      if (prop === 'extend') {
        return (...args: Parameters<typeof inner.extend>) => wrapBoardOrderTest(inner.extend(...args) as T)
      }
      return Reflect.get(target, prop, target)
    },
  })
}

export const test = wrapBoardOrderTest(extendedTest)
