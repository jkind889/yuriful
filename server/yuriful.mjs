// The `yuriful` command (agent canvas, Slice 4): `npm run yuriful -- <folder> boards | outline <board> | read <board> [<frame or card>] | find <words…>`.
//
// Plain JavaScript that any Node can read, as `vault.mjs` is, so that a Node too old for Yuriful is
// told so in one line. The command itself (`readingCommand.ts`) is TypeScript, loaded through Vite's
// module runner as `vault.mjs` loads `command.ts`. It reads the folder and writes nothing.
import { fileURLToPath } from 'url'

var parts = process.versions.node.split('.')
var major = Number(parts[0])
var minor = Number(parts[1])
// Vite 8's own requirement: ^20.19.0 || >=22.12.0.
if (!(major > 22 || (major === 22 && minor >= 12) || (major === 20 && minor >= 19))) {
  process.stderr.write('Yuriful needs Node 20.19, 22.12 or newer. This computer has Node ' + process.versions.node + '.\n')
  process.exit(1)
}

/** Writes all of `text` and then calls `done`, so that output piped to another program is never cut short by the exit. */
function write(stream, text, done) {
  if (text === '') return done()
  stream.write(text, 'utf8', function () {
    done()
  })
}

import('vite')
  .then(function (vite) {
    return vite.runnerImport(fileURLToPath(new URL('./readingCommand.ts', import.meta.url)))
  })
  .then(function (loaded) {
    var out = ''
    var err = ''
    return loaded.module
      .run(process.argv.slice(2), {
        out: function (text) {
          out += text
        },
        err: function (text) {
          err += text
        },
      })
      .then(function (code) {
        write(process.stdout, out, function () {
          write(process.stderr, err, function () {
            process.exit(code)
          })
        })
      })
  })
  .catch(function (e) {
    process.stderr.write('Yuriful could not start: ' + (e && e.stack ? e.stack : String(e)) + '\n')
    process.exit(1)
  })
