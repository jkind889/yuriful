// Run both complete suites. Leave most cores to Chromium, which is the longer
// run. On smaller machines, avoid competing for memory and run them in turn.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { availableParallelism, totalmem } from 'node:os'
import { once } from 'node:events'
import { resolve } from 'node:path'

// Workers and real vault commands repeatedly load the same Node dependencies.
process.env.NODE_COMPILE_CACHE ??= resolve('.vite/node-compile')

const VITEST_BIN = resolve('node_modules/vitest/vitest.mjs')
const PLAYWRIGHT_BIN = resolve('node_modules/@playwright/test/cli.js')

async function runTool(binPath, subcommand, npmScript, extraArgs = [], extraEnv = {}) {
  const env = { ...process.env, ...extraEnv }
  const useDirect = existsSync(binPath)
  const cmdArgs = useDirect
    ? [binPath, subcommand, ...extraArgs]
    : [process.env.npm_execpath, 'run', npmScript, ...(extraArgs.length ? ['--', ...extraArgs] : [])]
  const child = spawn(process.execPath, cmdArgs, { stdio: 'inherit', env })
  const [code] = await once(child, 'exit')
  if (code !== 0) process.exitCode = 1
}

const cores = availableParallelism()
console.time('Unit and browser tests')
if (cores >= 12 && totalmem() >= 24 * 1024 ** 3) {
  const vitestWorkers = process.env.VITEST_WORKERS || String(Math.min(8, Math.floor(cores / 3)))
  const pwWorkers = process.env.PW_WORKERS || String(Math.max(1, Math.min(18, Math.floor(cores * 0.75))))
  await Promise.all([
    runTool(VITEST_BIN, 'run', 'test', ['--maxWorkers', vitestWorkers]),
    runTool(PLAYWRIGHT_BIN, 'test', 'test:e2e', [], { PW_WORKERS: pwWorkers }),
  ])
} else {
  await runTool(VITEST_BIN, 'run', 'test')
  await runTool(PLAYWRIGHT_BIN, 'test', 'test:e2e')
}
console.timeEnd('Unit and browser tests')
