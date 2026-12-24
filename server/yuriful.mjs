#!/usr/bin/env node
// The `yuriful` command (agent canvas, Slice 4):
// `npm run --silent yuriful -- <folder> boards | outline <board> | read <board> [<frame or card>] | find <words…> | mcp`.
//
// Plain JavaScript that any Node can read, as `vault.mjs` is, so that a Node too old for Yuriful is
// told so in one line. The command itself (`readingCommand.ts`) is TypeScript, loaded through Vite's
// module runner as `vault.mjs` loads `command.ts`. It is loaded from this checkout whatever folder the
// command is run in. npm runs a script in the checkout and leaves the caller's folder in INIT_CWD.
//
// What a reading prints is collected and written when it is done. With `mcp`, an agent's client
// starts this file and speaks the protocol on standard input and output: the protocol writes to
// standard output as it goes, one message a line, and nothing else is written there. Errors go to
// the error stream as they happen.
import { fileURLToPath } from 'url'

var root = fileURLToPath(new URL('../', import.meta.url))
var callerFolder = process.env.npm_lifecycle_event === 'yuriful' ? process.env.INIT_CWD : undefined

var parts = process.versions.node.split('.')
var major = Number(parts[0])
var minor = Number(parts[1])
// Vite 8's own requirement: ^20.19.0 || >=22.12.0.
if (!(major > 22 || (major === 22 && minor >= 12) || (major === 20 && minor >= 19))) {
  process.stderr.write('Yuriful needs Node 20.19, 22.12 or newer. This computer has Node ' + process.versions.node + '.\n')
  process.exit(1)
}

/** Writes all of `text` (also nothing, which waits for what was written before) and then calls `done`, so that output piped to another program is never cut short by the exit. */
function write(stream, text, done) {
  stream.write(text, 'utf8', function () {
    done()
  })
}

import('vite')
  .then(function (vite) {
    return vite.runnerImport(fileURLToPath(new URL('./readingCommand.ts', import.meta.url)), { root: root })
  })
  .then(function (loaded) {
    var out = ''
    return loaded.module
      .run(process.argv.slice(2), {
        out: function (text) {
          out += text
        },
        err: function (text) {
          process.stderr.write(text, 'utf8')
        },
        cwd: callerFolder || undefined,
      })
      .then(function (code) {
        write(process.stdout, out, function () {
          write(process.stderr, '', function () {
            process.exit(code)
          })
        })
      })
  })
  .catch(function (e) {
    process.stderr.write('Yuriful could not start: ' + (e && e.stack ? e.stack : String(e)) + '\n')
    process.exit(1)
  })
