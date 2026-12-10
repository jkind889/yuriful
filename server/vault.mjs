// The `vault` command (agent canvas, Slice 2): `npm run vault -- <folder> [--port <n>] [--device <name>] [--init]`.
//
// Plain JavaScript that any Node can read, so that a Node too old for Yuriful is told so in one line
// rather than failing on syntax it does not know. The command itself (`command.ts`) is TypeScript
// and is loaded through Vite's module runner, the transform the development server already uses, so
// it needs exactly the Node that Vite needs and no TypeScript support of Node's own.
import { fileURLToPath } from 'url'

var parts = process.versions.node.split('.')
var major = Number(parts[0])
var minor = Number(parts[1])
// Vite 8's own requirement: ^20.19.0 || >=22.12.0.
if (!(major > 22 || (major === 22 && minor >= 12) || (major === 20 && minor >= 19))) {
  process.stderr.write('Yuriful needs Node 20.19, 22.12 or newer. This computer has Node ' + process.versions.node + '.\n')
  process.exit(1)
}

var root = fileURLToPath(new URL('..', import.meta.url))
import('vite')
  .then(function (vite) {
    return vite.runnerImport(fileURLToPath(new URL('./command.ts', import.meta.url)))
  })
  .then(function (loaded) {
    return loaded.module.main(process.argv.slice(2), { root: root })
  })
  .catch(function (e) {
    process.stderr.write('Yuriful could not start: ' + (e && e.stack ? e.stack : String(e)) + '\n')
    process.exit(1)
  })
