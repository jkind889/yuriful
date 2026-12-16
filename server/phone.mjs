// Foreground Serve owns the route only for the lifetime of this command.
// Its target is a dedicated capture listener, never the vault or Vite.
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runnerImport } from 'vite'

const cli = process.platform === 'win32' ? join(process.env.ProgramFiles, 'Tailscale', 'tailscale.exe') : 'tailscale'
const status = (...args) => JSON.parse(execFileSync(cli, [...args, '--json'], { encoding: 'utf8', timeout: 10000 }))

async function main() {
  if (process.argv.length !== 4) throw Error('Run npm run phone -- <folder> <machine.ts.net>.')
  const folder = realpathSync(process.argv[2])
  const domain = process.argv[3].toLowerCase()
  const state = status('status')
  const login = state.User?.[state.Self?.UserID]?.LoginName
  if (!state.Self?.Online || !login) throw Error('Sign in to Tailscale on this computer.')
  if (state.Self.DNSName !== domain + '.' || !state.CertDomains?.includes(domain)) {
    throw Error('Check your Tailscale machine name and enable HTTPS certificates.')
  }
  const port = 8443
  const host = domain + ':' + port
  const config = status('serve', 'status')
  const routes = [config, ...Object.values(config.Foreground ?? {})]
  if (routes.some(route => route.TCP?.[port] || route.Web?.[host] || route.AllowFunnel?.[host])) {
    throw Error('Tailscale is already using port 8443. Check tailscale serve status.')
  }
  const load = async (file) => (await runnerImport(fileURLToPath(new URL(file, import.meta.url)))).module
  const { findRunningVault } = await load('./local.ts')
  if (!await findRunningVault(folder)) throw Error('Start Yuriful on this folder first.')
  const { phoneServer } = await load('./phone.ts')
  const server = phoneServer(folder, host, login)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const target = 'http://127.0.0.1:' + server.address().port
  const serve = spawn(cli, ['serve', '--https=' + port, target], { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true })
  const stop = () => serve.kill()
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    const [code, signal] = await once(serve, 'exit')
    if (code && !signal) throw Error('Tailscale Serve stopped. Check the Tailscale app.')
  } finally {
    server.close()
  }
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
