// Run both complete suites. Leave most cores to Chromium, which is the longer
// run. On smaller machines, avoid competing for memory and run them in turn.
import { spawn } from 'node:child_process'
import { availableParallelism, totalmem } from 'node:os'
import { once } from 'node:events'
import { resolve } from 'node:path'

// Workers and real vault commands repeatedly load the same Node dependencies.
process.env.NODE_COMPILE_CACHE ??= resolve('.vite/node-compile')

async function run(script, ...args) {
  const child = spawn(process.execPath, [process.env.npm_execpath, 'run', script, '--', ...args], { stdio: 'inherit' })
  const [code] = await once(child, 'exit')
  if (code !== 0) process.exitCode = 1
}

const cores = availableParallelism()
console.time('Unit and browser tests')
if (cores >= 12 && totalmem() >= 24 * 1024 ** 3) {
  await Promise.all([run('test', '--maxWorkers', String(Math.min(8, Math.floor(cores / 4)))), run('test:e2e')])
} else {
  await run('test')
  await run('test:e2e')
}
console.timeEnd('Unit and browser tests')
