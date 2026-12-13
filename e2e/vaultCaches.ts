/**
 * The Vite cache folders of the Yuriful servers the browser tests start (`node server/vault.mjs`).
 *
 * Several workers start servers at the same moment. Sharing one cache (`.vite/vault`), one server would
 * replace the optimised dependencies while another was serving them: a server failing to start with
 * `EPERM ... rmdir '.vite/vault/deps'`, or a page whose modules answer 504. So each Playwright worker
 * gives its servers a folder of their own, `.vite/e2e-vault-<E2E_PORT>-<parallel index>`, through the
 * server's `YURIFUL_VITE_CACHE_DIR` (`viteCacheDir` in `server/command.ts`). A worker's tests run one
 * after another and share it, so the dependencies are optimised once per worker. A server started while
 * another of the same worker is still running gets a folder of its own (`...-<index>-<n>`). The run's
 * folders are removed when it starts (a killed run's leftovers) and when it ends (`vaultCaches.setup.ts`,
 * `vaultCaches.teardown.ts`); `.vite/` is ignored by Git, TypeScript and the linter.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const VITE_ROOT = path.join(REPO_ROOT, '.vite')

/** The variable `server/command.ts` reads (`VITE_CACHE_DIR_ENV`), repeated so the tests do not load the server. */
const VITE_CACHE_DIR_ENV = 'YURIFUL_VITE_CACHE_DIR'

/** The run's port, as `playwright.config.ts` reads it: two runs in one checkout on different ports never share a folder. */
const runPort = (): string => String(Number(process.env.E2E_PORT ?? 5199))

const ownFolder = (name: string): RegExp => new RegExp(`^e2e-vault-${name}-\\d+(?:-\\d+)?$`)

/** The slots of this worker's folders held by a server that has not been cleaned up yet (0 is the worker's own). */
const held = new Set<number>()

export interface VaultCache {
  /** The environment to start the server with. */
  readonly env: NodeJS.ProcessEnv
  /** Lets another server of this worker use the folder. Safe to call twice. */
  release(): void
}

/**
 * Seeds a fresh worker cache folder from `.vite/vault` (or `.vite/dev`) when pre-optimized
 * dependencies already exist, so `@vault-process` workers don't each re-optimize from scratch.
 * Falls back quietly to a fresh cache if anything is missing or busy.
 */
function seedVaultCache(dest: string): void {
  try {
    if (fs.existsSync(dest)) return
    for (const candidate of ['vault', 'dev']) {
      const src = path.join(VITE_ROOT, candidate)
      let st: fs.Stats
      try {
        st = fs.lstatSync(src)
      } catch {
        continue
      }
      if (st.isSymbolicLink() || !st.isDirectory()) continue
      if (!fs.existsSync(path.join(src, 'deps', '_metadata.json'))) continue
      fs.cpSync(src, dest, {
        recursive: true,
        errorOnExist: false,
        filter: (p) => !path.basename(p).startsWith('deps_temp'),
      })
      return
    }
  } catch {
    try {
      fs.rmSync(dest, { recursive: true, force: true })
    } catch {
      /* fall back to a fresh cache */
    }
  }
}

/** A cache folder for one server of the worker with this parallel index: the worker's own, unless one of its servers holds it. */
export function claimWorkerCache(parallelIndex: number, env: NodeJS.ProcessEnv = process.env): VaultCache {
  let slot = 0
  while (held.has(slot)) slot++
  held.add(slot)
  const name = `e2e-vault-${runPort()}-${parallelIndex}${slot === 0 ? '' : `-${slot}`}`
  const dir = path.join(VITE_ROOT, name)
  seedVaultCache(dir)
  let released = false
  return {
    env: { ...env, [VITE_CACHE_DIR_ENV]: dir },
    release() {
      if (released) return
      released = true
      held.delete(slot)
    },
  }
}

/**
 * Removes this run's cache folders (`.vite/e2e-vault-<E2E_PORT>-*`) and nothing else: never `.vite/dev`,
 * `.vite/vault` or another port's, and never through a link. A folder that cannot be removed is named on
 * standard error and left; the run does not fail for it.
 */
export function removeVaultCaches(): void {
  let top: fs.Stats
  try {
    top = fs.lstatSync(VITE_ROOT)
  } catch {
    return
  }
  if (top.isSymbolicLink() || !top.isDirectory()) return
  const own = ownFolder(runPort())
  for (const name of fs.readdirSync(VITE_ROOT)) {
    if (!own.test(name)) continue
    const dir = path.join(VITE_ROOT, name)
    try {
      const st = fs.lstatSync(dir)
      if (st.isSymbolicLink() || !st.isDirectory()) {
        process.stderr.write(`Left ${dir}: it is not a folder the browser tests made.\n`)
        continue
      }
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
    } catch (e) {
      const why = (e as NodeJS.ErrnoException).code ?? String(e)
      process.stderr.write(`Could not remove ${dir} (${why}); a test server may still be using it.\n`)
    }
  }
}
