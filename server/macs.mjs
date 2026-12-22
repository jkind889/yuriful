// Private HTTPS for named Macs, iPhones and iPads. Serve owns the route only while this command runs.
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync, realpathSync } from 'node:fs'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { build, runnerImport } from 'vite'

const cli = process.platform === 'win32' ? join(process.env.ProgramFiles, 'Tailscale', 'tailscale.exe') : 'tailscale'
async function status(...args) {
  const { stdout } = await promisify(execFile)(cli, [...args, '--json'], { timeout: 10000, windowsHide: true })
  return JSON.parse(stdout)
}

export async function editorFiles() {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const result = await build({ root, logLevel: 'error', build: { write: false, sourcemap: false } })
  const files = new Map()
  const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' }
  for (const output of result.output) {
    const type = types[extname(output.fileName)]
    if (!type) throw Error('Unknown editor file type for ' + output.fileName)
    files.set('/' + output.fileName, { type, body: output.type === 'chunk' ? output.code : output.source })
  }
  files.set('/favicon.svg', { type: 'image/svg+xml', body: readFileSync(join(root, 'public/favicon.svg')) })
  return files
}

// Coalesce the page's burst of requests. If refreshing fails, deny access
// until the next successful lookup. Pin every named device at startup.
function peersFor(initial, select) {
  let cached, until = 0
  const addresses = state => {
    if (!state.Self?.Online || state.Self.ID !== initial.Self.ID || state.Self.UserID !== initial.Self.UserID) return new Map()
    return select(Object.values(state.Peer ?? {}))
  }
  return async ip => {
    if (Date.now() >= until) {
      until = Date.now() + 5000
      cached = status('status').then(addresses).catch(() => new Map())
    }
    return (await cached).get(ip)
  }
}

async function main([dir, ...names]) {
  if (!dir || !names.length || names.some(n => !/^[a-z0-9][a-z0-9-]{0,62}$/.test(n))) {
    throw Error('Run npm run macs -- <folder> <device-name> [another-device-name]. Use the short Tailscale names of your Macs, iPhones and iPads.')
  }
  const folder = realpathSync(dir)
  process.env.NODE_ENV = 'production'
  const state = await status('status')
  const login = state.User?.[state.Self?.UserID]?.LoginName
  if (!state.Self?.Online || !login) throw Error('Sign in to Tailscale on this computer.')
  const host = state.Self.DNSName.replace(/\.$/, '')
  if (!state.CertDomains?.includes(host)) throw Error('Enable Tailscale HTTPS certificates first.')
  const config = await status('serve', 'status')
  if ([config, ...Object.values(config.Foreground ?? {})].some(route =>
    route.TCP?.[443] || route.Web?.[host + ':443'] || route.AllowFunnel?.[host + ':443'])) {
    throw Error('Tailscale is already using port 443. Check tailscale serve status --json.')
  }
  const load = async file => (await runnerImport(fileURLToPath(new URL(file, import.meta.url)))).module
  const { findRunningVault } = await load('./local.ts')
  if (!await findRunningVault(folder)) throw Error('Start Yuriful on this folder first.')
  const { accessLines, deviceAccess, macEditor } = await load('./macEditor.ts')
  const suffix = host.slice(host.indexOf('.'))
  const devices = names.map(name => name + suffix)
  const { roles, select } = deviceAccess(state.Self.UserID, devices, Object.values(state.Peer ?? {}))
  const roleOf = peersFor(state, select)
  const digest = process.env.YURIFUL_MCP_TOKEN_SHA256
  // Agent tools are for Macs. A link with only phones has none.
  const mcp = digest && [...roles.values()].includes('editor') ? (await load('./remoteMcp.ts')).createRemoteMcp(folder, digest) : undefined
  const server = macEditor(folder, { host, login, roleOf }, await editorFiles(), mcp)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const target = 'http://127.0.0.1:' + server.address().port
  const serve = spawn(cli, ['serve', '--https=443', target], { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true })
  const stop = () => serve.kill()
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    for (const line of accessLines(roles, host)) console.log(line)
    if (mcp) console.log('Private agent tools at https://' + host + '/mcp')
    const [code, signal] = await once(serve, 'exit')
    if (code && !signal) throw Error('Tailscale Serve stopped. Check the Tailscale app.')
  } finally {
    server.close()
    server.closeAllConnections()
    await mcp?.close()
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
