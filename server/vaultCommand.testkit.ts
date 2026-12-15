/** Real process tests share the same CLI, readiness check and shutdown paths across Vitest and Playwright. */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))

export async function getFreePort(): Promise<number> {
  const srv = net.createServer()
  await new Promise<void>((resolve, reject) => {
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => resolve())
  })
  const port = (srv.address() as AddressInfo).port
  await new Promise<void>((resolve) => srv.close(() => resolve()))
  return port
}

/**
 * Resolves how to invoke `npm run vault` cleanly across platforms.
 * On Windows, Node 24 throws EINVAL when spawning `.cmd` files without a shell and warns (DEP0190)
 * when passing args with `shell: true`; invoking Node on `npm-cli.js` directly avoids both and
 * preserves spaces in folder paths. Falls back to `npm.cmd` with `shell: true` if `npm-cli.js` is absent.
 */
function npmSpawnSpec(vaultArgs: readonly string[]): { command: string; args: string[]; shell: boolean } {
  const npmArgs = vaultArgs.length > 0 ? ['run', 'vault', '--', ...vaultArgs] : ['run', 'vault']
  if (process.platform === 'win32') {
    const envExec = process.env.npm_execpath
    if (envExec && /\.[cm]?js$/i.test(envExec) && fs.existsSync(envExec)) {
      return { command: process.execPath, args: [envExec, ...npmArgs], shell: false }
    }
    const bundledCli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
    if (fs.existsSync(bundledCli)) {
      return { command: process.execPath, args: [bundledCli, ...npmArgs], shell: false }
    }
    return { command: 'npm.cmd', args: npmArgs, shell: true }
  }
  return { command: 'npm', args: npmArgs, shell: false }
}

// Keep an npm success and refusal. The remaining cases exercise the same CLI directly.
function directSpawnSpec(args: readonly string[]) {
  return { command: process.execPath, args: [path.join(REPO_ROOT, 'server', 'vault.mjs'), ...args], shell: false }
}

async function within<T>(work: Promise<T>, ms: number, message: () => string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message())), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

interface LaunchOptions {
  env?: NodeJS.ProcessEnv
  npm?: boolean
}

function launch(args: readonly string[], { npm, env }: LaunchOptions) {
  // Only the package-script checks need a shell between the test and the server.
  const spec = npm ? npmSpawnSpec(args) : directSpawnSpec(args)
  const child = spawn(spec.command, spec.args, {
    cwd: REPO_ROOT,
    env,
    shell: spec.shell,
    detached: process.platform !== 'win32',
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', (s: string) => { stdout += s })
  child.stderr.setEncoding('utf8').on('data', (s: string) => { stderr += s })
  child.stdin.on('error', () => { /* The command may already have closed its input. */ })
  const closed = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve) // includes the last bytes on stderr
  })
  const exited = () => child.exitCode !== null || child.signalCode !== null
  async function kill() {
    if (!exited() && child.pid !== undefined) {
      if (!npm) child.kill('SIGKILL')
      else if (process.platform === 'win32') {
        spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true })
      } else {
        process.kill(-child.pid, 'SIGKILL')
      }
    }
    await within(closed, 5000, () => 'Vault command did not exit after a hard stop')
  }
  return { child, closed, exited, kill, out: () => stdout, err: () => stderr }
}

/** A refusal must exit on its own. A stalled or signalled command fails the check. */
export async function runVaultCommandToExit(args: readonly string[], opts: LaunchOptions = {}) {
  const proc = launch(args, opts)
  proc.child.stdin.end()
  try {
    const code = await within(proc.closed, 20_000, () => 'Expected the vault command to refuse and exit')
    if (code === null) throw new Error('Vault command ended by signal instead of refusing')
    return { code, stderr: proc.err() }
  } finally {
    await proc.kill()
  }
}

export async function launchVault(folder: string, port: number, extraArgs: readonly string[] = [], opts: LaunchOptions = {}) {
  const url = `http://127.0.0.1:${port}`
  const proc = launch([folder, '--port', String(port), ...extraArgs], opts)
  const { child, closed, exited, kill } = proc
  const diagnostic = () => `Expected ready line for ${url}.\nstdout:\n${proc.out()}\nstderr:\n${proc.err()}`
  const ready = new Promise<{ readyLine: string; linesBeforeReady: string[] }>((resolve, reject) => {
    let found = false
    const check = (final: boolean) => {
      const lines = proc.out().split(/\r?\n/)
      if (!final) lines.pop()
      const index = lines.findIndex((line) => line.includes(url))
      if (index >= 0) {
        found = true
        child.stdout.off('data', onData)
        resolve({ readyLine: lines[index]!, linesBeforeReady: lines.slice(0, index) })
      }
    }
    const onData = () => check(false)
    child.stdout.on('data', onData)
    void closed.then(() => {
      if (!found) check(true)
      if (!found) reject(new Error(diagnostic()))
    }, reject)
  })
  try {
    const result = await within(ready, 45_000, diagnostic)
    return {
      ...result, url, exited, kill,
      endStdin: () => child.stdin.end(),
      async stop() {
        if (!exited()) {
          if (process.platform === 'win32') child.stdin.write('\x03')
          else if (opts.npm && child.pid !== undefined) process.kill(-child.pid, 'SIGINT')
          else child.kill('SIGINT')
        }
        try {
          return await within(closed, 10_000, () => 'Vault command did not stop cleanly')
        } finally {
          await kill()
        }
      },
    }
  } catch (err) {
    await kill()
    throw err
  }
}
