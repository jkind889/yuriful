import { availableParallelism } from 'node:os'
import { defineConfig, devices } from '@playwright/test'
import { otherBoardsPlaces } from './src/persistence/testing/otherBoardsShape.ts'

/**
 * Real-browser regression tests (see e2e/). Each test gets a fresh browser context,
 * so IndexedDB/localStorage are isolated per test and nothing depends on your profile.
 *
 * Browser selection (portable by default):
 *   - default: Playwright's bundled Chromium  ->  `npm run test:e2e:install` once
 *   - PW_CHANNEL=msedge | chrome               ->  use a browser already installed on this machine
 *   - PW_WORKERS=N                             ->  override worker count (default capped at 12)
 *   - E2E_PORT=NNNN                            ->  test server port (default 5199)
 */
const port = Number(process.env.E2E_PORT ?? 5199)
const baseURL = `http://127.0.0.1:${port}`
const channel = process.env.PW_CHANNEL || undefined
const defaultWorkers = Math.max(1, Math.min(16, Math.floor(availableParallelism() * 0.75)))
const parsedWorkers = Number(process.env.PW_WORKERS)
const workers = Number.isInteger(parsedWorkers) && parsedWorkers >= 1 ? parsedWorkers : defaultWorkers

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  workers,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  // Screenshots on failure. CI also records traces. Use --trace on locally to investigate.
  outputDir: 'test-results',
  // The Vite caches of the Yuriful servers the tests start, one per worker (e2e/vaultCaches.ts): this run's
  // are removed before it starts, in case a killed run left them, and when it ends.
  globalSetup: './e2e/vaultCaches.setup.ts',
  globalTeardown: './e2e/vaultCaches.teardown.ts',
  use: {
    baseURL,
    // The browser tests written before paper (Slice 5) create text boxes with the Text tool and check
    // the sizes and places of bare ones: in every test's browser a new text box is bare, as it was when
    // they were written (BARE_NEW_TEXT_KEY in src/editor/Editor.ts, read by development builds only).
    // e2e/paper.spec.ts starts from an empty storage state to test paper itself.
    storageState: { cookies: [], origins: [{ origin: baseURL, localStorage: [{ name: 'yuriful:test:bare-new-text', value: '1' }] }] },
    trace: process.env.CI ? 'retain-on-failure' : 'off',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], channel, viewport: { width: 1280, height: 800 } },
    },
    // Only scenarios where board selection or a write can affect a sibling.
    ...otherBoardsPlaces(process.env).map((place) => ({
      name: `chromium, other boards ${place}`,
      grep: /@board-order\b/,
      metadata: { otherBoards: place },
      use: { ...devices['Desktop Chrome'], channel, viewport: { width: 1280, height: 800 } },
    })),
  ],
  webServer: {
    command: `node e2e/serve.mjs ${port}`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 60_000,
  },
})
