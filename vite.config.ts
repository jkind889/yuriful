/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { OTHER_BOARDS_ENV, OTHER_BOARDS_FILES, otherBoardsPlaces } from './src/persistence/testing/otherBoardsShape.ts'

// Reuse the worker across isolated DOMs. Keep the block round-trip checks
// in a process of their own: they compare prototypes across structuredClone.
const nodeEditorTests = [
  'src/editor/textBlocksRule.buttons.test.ts',
  'src/editor/textBlocksRule.replace.test.ts',
]
const domTests = ['src/editor/**/*.test.ts', 'src/ui/**/*.test.ts', 'src/phone/**/*.test.{ts,tsx}', 'src/input/**/*.test.ts', 'src/persistence/liveClient*.test.ts', 'src/render/previewRenderer.test.ts']
const dedicated = ['src/editor/Editor.blocks.test.ts']
const modelTests = ['src/model/**/*.test.ts']
// Tests from before paper make bare text boxes, as when they were written (see the file).
const setupFiles = ['src/editor/testing/bareNewText.ts']

export default defineConfig({
  plugins: [react()],
  // In the checkout itself, not under node_modules: checkouts that share one node_modules through a link
  // (worktrees, a reviewer's copy) would otherwise rebuild each other's dependency cache while their
  // dev servers run, and pages then fail to load. `server/command.ts` keeps the vault's beside it.
  cacheDir: '.vite/dev',
  // The Node compile cache alone can add thousands of files to each new vault watcher.
  server: { watch: { ignored: ['**/.vite/**'] } },
  build: {
    rollupOptions: { input: { index: 'index.html', phone: 'phone.html', render: 'render.html' } },
    // Fabric.js alone is about a quarter of the bundle; a single chunk is fine for a desktop editor. The
    // editor also imports ProseMirror and the whole text engine (the scene layer, live editing),
    // and the saver imports the board operations (about 4 kB), which took the chunk just past 1100.
    chunkSizeWarningLimit: 1200,
  },
  test: {
    environment: 'jsdom',
    tags: [{ name: 'base-only', description: 'No sibling boards are seeded for this case' }],
    projects: [
      {
        extends: true,
        test: {
          name: 'one board',
          environment: 'node',
          pool: 'threads',
          isolate: false,
          restoreMocks: true,
          unstubGlobals: true,
          include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'server/**/*.test.ts'],
          exclude: [...modelTests, ...domTests],
          setupFiles: [],
        },
      },
      {
        extends: true,
        test: {
          name: 'DOM',
          include: domTests,
          exclude: [...dedicated, ...nodeEditorTests],
          pool: 'vmThreads',
          setupFiles,
        },
      },
      {
        extends: true,
        test: { name: 'blocks', include: dedicated, setupFiles },
      },
      {
        extends: true,
        // Pure model tests can share imports within a worker. Keep real Node
        // prototypes for structuredClone and fresh environments for storage.
        test: {
          name: 'model',
          include: [...modelTests, ...nodeEditorTests],
          environment: 'node',
          pool: 'threads',
          isolate: false,
          setupFiles: [],
        },
      },
      // Step 3-0 of the Slice 3 plan: the tests that start Yuriful on a folder, again, on a folder that
      // also holds two other boards (src/persistence/testing/otherBoardsShape.ts holds the switch).
      ...otherBoardsPlaces(process.env).map((place) => ({
        extends: true as const,
        test: {
          name: `other boards ${place}`,
          environment: 'node' as const,
          pool: 'threads' as const,
          isolate: false,
          restoreMocks: true,
          unstubGlobals: true,
          include: [...OTHER_BOARDS_FILES],
          env: { [OTHER_BOARDS_ENV]: place },
          setupFiles: ['src/persistence/testing/otherBoards.setup.ts'],
        },
      })),
    ],
  },
})
