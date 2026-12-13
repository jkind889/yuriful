import { availableParallelism } from 'node:os'
import { defineConfig, devices } from '@playwright/test'
import { OTHER_BOARDS_SPEC_TESTS, OTHER_BOARDS_SPECS, otherBoardsPlaces, SINGLE_BOARD_SPEC_TESTS } from './src/persistence/testing/otherBoardsShape.ts'

/**
 * Real-browser regression tests (see e2e/). Each test gets a fresh browser context,
 * so IndexedDB/localStorage are isolated per test and nothing depends on your profile.
 *
 * Browser selection (portable by default):
 *   - default: Playwright's bundled Chromium  ->  `npm run test:e2e:install` once
 *   - PW_CHANNEL=msedge | chrome               ->  use a browser already installed on this machine
 *   - E2E_PORT=NNNN                            ->  test server port (default 5199)
 */
const port = Number(process.env.E2E_PORT ?? 5199)
const baseURL = `http://127.0.0.1:${port}`
const channel = process.env.PW_CHANNEL || undefined

/**
 * Step 3-0: what the second shape leaves out. The tests named in SINGLE_BOARD_SPEC_TESTS, and in each
 * spec of OTHER_BOARDS_SPEC_TESTS every test but the ones it names. Playwright matches these against
 * "<project> <spec file> <describe titles> <test title>", so the spec's file name comes first and the
 * titles it keeps must not follow it.
 */
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const secondShapeLeavesOut: RegExp[] = [
  // Browser-only checks, failed starts and geometry sweeps have no board-order variant.
  /@base-only\b/,
  ...SINGLE_BOARD_SPEC_TESTS.map((t) => t.title),
  ...OTHER_BOARDS_SPEC_TESTS.map(({ spec, titles }) => {
    const kept = titles.map((t) => t.source.replace(/^\^/, '')).join('|')
    return new RegExp(`(?:^| )${escapeRe(spec)} (?!.*(?:${kept}))`)
  }),
]

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  workers: Math.max(1, Math.min(16, Math.floor(availableParallelism() * 0.75))),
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
    // Step 3-0 of the Slice 3 plan: the specs that open a board in a folder, again, on a folder that also
    // holds two other boards (src/persistence/testing/otherBoardsShape.ts holds the switch; e2e/vaultProcess.ts seeds them).
    ...otherBoardsPlaces(process.env).map((place) => ({
      name: `chromium, other boards ${place}`,
      testMatch: [...OTHER_BOARDS_SPECS, ...OTHER_BOARDS_SPEC_TESTS.map((t) => t.spec)].map((spec) => `**/${spec}`),
      grepInvert: secondShapeLeavesOut.length > 0 ? secondShapeLeavesOut : undefined,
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
