// One immutable app per Playwright invocation. Preserve the module URLs the browser
// probes import, so a probe patches the same Editor that the app instantiates.
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const entries = [
  'src/main.tsx',
  'src/editor/Editor.ts',
  'src/editor/cropLayer.ts',
  'src/editor/frameArrange.ts',
  'src/editor/objects.ts',
  'src/editor/renderFrameBitmap.ts',
  'src/editor/sceneLayer.ts',
  'src/editor/stillImage.ts',
  'src/editor/testing/fabricTextOracle.ts',
  'src/editor/testing/textHarness.ts',
  'src/editor/textSchema.ts',
  'src/editor/textSession.ts',
  'src/model/crop.ts',
  'src/model/richText.ts',
  'src/model/textDoc.ts',
  'src/persistence/boardStore.ts',
  'src/persistence/prefsStore.ts',
  'src/persistence/testing/legacyStoreV1.ts',
]

// Use production React by default (no StrictMode double-mounts or dev bundle bloat),
// while keeping import.meta.env.DEV true so the bare-new-text test preference still works.
const mode = process.env.YURIFUL_E2E_DEV_REACT === '1' ? 'development' : 'production'
process.env.NODE_ENV = mode
const common = {
  configFile: false,
  resolve: {
    alias: [
      { find: /^\.\.\/persistence\/autosave\.ts$/, replacement: fileURLToPath(new URL('./interactionAutosave.ts', import.meta.url)) },
      { find: /^\.\/boardStore\.ts$/, replacement: fileURLToPath(new URL('./interactionBoardStore.ts', import.meta.url)) },
      { find: /^\.\/wheelGesture\.ts$/, replacement: fileURLToPath(new URL('./interactionWheelGesture.ts', import.meta.url)) },
    ],
  },
  mode,
  define: { 'import.meta.env.DEV': 'true' },
  logLevel: 'error',
}
// The phone view is a page of its own, with a style sheet the editor's page must not get.
const phoneBuild = build({
  ...common,
  build: {
    write: false,
    cssCodeSplit: false,
    cssMinify: false,
    target: 'esnext',
    rolldownOptions: {
      input: 'src/phone/main.tsx',
      output: { entryFileNames: 'phone/main.js', chunkFileNames: 'phone/[name]-[hash].js', assetFileNames: 'phone/[name][extname]' },
    },
  },
})
const result = await build({
  ...common,
  build: {
    write: false,
    cssCodeSplit: false,
    cssMinify: false,
    target: 'esnext',
    rolldownOptions: {
      input: Object.fromEntries(entries.map(file => [file, file])),
      preserveEntrySignatures: 'strict',
      output: {
        entryFileNames: '[name]',
        chunkFileNames: 'chunks/[name]-[hash].js',
        // Fetch the editor and the modules shared with probes in one request.
        codeSplitting: { groups: [{ name: 'shared', minShareCount: 2 }] },
      },
    },
  },
})

const MAIN_PROBE_HOOK = `window.__yurifulE2eBundle = true;
import { Editor as __E2eEditor } from '/src/editor/Editor.ts';
import { idOf as __e2eIdOf, toRecord as __e2eToRecord } from '/src/editor/objects.ts';
import { cropOverlay as __e2eCropOverlay } from '/src/editor/cropLayer.ts';
import { boxOf as __e2eBoxOf } from '/src/editor/frameArrange.ts';
import { CROP_HANDLES as __e2eCropHandles } from '/src/model/crop.ts';
import { textOffsetAt as __e2eTextOffsetAt } from '/src/editor/textSchema.ts';
const __e2eTools = { Editor: __E2eEditor, idOf: __e2eIdOf, toRecord: __e2eToRecord, cropOverlay: __e2eCropOverlay, boxOf: __e2eBoxOf, CROP_HANDLES: __e2eCropHandles, textOffsetAt: __e2eTextOffsetAt };
if (typeof window.__yurifulBeforeMain === 'function') window.__yurifulBeforeMain(__e2eTools);
const __e2eOrigInit = __E2eEditor.prototype.init;
__E2eEditor.prototype.init = function (...__args) {
  if (typeof window.__yurifulOnEditorInit === 'function') window.__yurifulOnEditorInit(this, __e2eTools, __args);
  const __res = __e2eOrigInit.apply(this, __args);
  if (typeof window.__yurifulAfterEditorInit === 'function') window.__yurifulAfterEditorInit(this, __e2eTools, __args);
  return __res;
};
`

const files = new Map()
for (const asset of result.output) {
  if (asset.type === 'chunk') {
    const path = '/' + asset.fileName
    const code = path === '/src/main.tsx' ? MAIN_PROBE_HOOK + asset.code : asset.code
    files.set(path, ['text/javascript', Buffer.from(code)])
  } else if (asset.fileName.endsWith('.css')) files.set('/src/styles.css', ['text/css', Buffer.from(asset.source)])
}
let phoneHtml = readFileSync('phone.html', 'utf8').replace('/src/phone/main.tsx', '/phone/main.js')
for (const asset of (await phoneBuild).output) {
  const css = asset.fileName.endsWith('.css')
  if (asset.type === 'chunk') files.set('/' + asset.fileName, ['text/javascript', Buffer.from(asset.code)])
  else if (css) files.set('/' + asset.fileName, ['text/css', Buffer.from(asset.source)])
  if (css) phoneHtml = phoneHtml.replace('</head>', '<link rel="stylesheet" href="/' + asset.fileName + '"></head>')
}
files.set('/phone.html', ['text/html', Buffer.from(phoneHtml)])
files.set('/__blank', ['text/html', Buffer.from('<!doctype html><title>blank</title>')])
files.set('/favicon.svg', ['image/svg+xml', readFileSync('public/favicon.svg')])
const html = readFileSync('index.html', 'utf8').replace('</head>', '<link rel="stylesheet" href="/src/styles.css"></head>')
// Send each worker the same frontend once, independent of its vault requests.
const bundle = JSON.stringify([['/', ['text/html', html]], ...Array.from(files, ([path, [type, bytes]]) => [path, [type, bytes.toString()]])])
createServer((req, res) => {
  const path = req.url.split('?')[0]
  if (path === '/__test_bundle') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(bundle)
    return
  }
  const file = files.get(path)
  if (!file && path !== '/' && path !== '/index.html' && !req.headers.accept?.includes('text/html')) {
    res.writeHead(404).end()
    return
  }
  const [type, body] = file ?? ['text/html', html]
  // Never cache HTML pages; JS/CSS entries (including /src/main.tsx) are immutable per run.
  const cacheControl = file ? 'private, max-age=3600, immutable' : 'no-store'
  res.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': cacheControl })
  res.end(body)
}).listen(Number(process.argv[2]), '127.0.0.1')
