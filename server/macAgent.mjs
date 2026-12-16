// Run under Node 22+ on the Mac. No npm packages, credentials in arguments or local vault.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const host = process.argv.at(-1)
if (!/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(host)) throw Error('Give the private Tailscale host name.')
const address = 'https://' + host + '/mcp'
const key = readFileSync(join(homedir(), 'Library/Application Support/Yuriful/agent.key'), 'utf8').trim()
if (!/^[a-f0-9]{64}$/.test(key)) throw Error('Check the Yuriful agent key.')
const headers = { authorization: 'Bearer ' + key, accept: 'application/json, text/event-stream', 'content-type': 'application/json' }

async function exchange(message) {
  const response = await fetch(address, {
    method: message ? 'POST' : 'DELETE', headers, redirect: 'error',
    body: message && JSON.stringify(message), signal: AbortSignal.timeout(message ? 120000 : 3000),
  })
  const body = await response.text()
  if (!response.ok) throw Error('Yuriful HTTP ' + response.status + '. Reconnect the agent and check Tailscale.')
  if (!body) return
  const reply = JSON.parse(body)
  if (message?.method === 'initialize' && reply.result) {
    const id = response.headers.get('mcp-session-id')
    if (!id) throw Error('Yuriful did not open an agent session.')
    headers['mcp-session-id'] = id
    headers['mcp-protocol-version'] = reply.result.protocolVersion
  }
  return reply
}

// Yuriful answers each request with JSON and acknowledges notifications with 202.
// Never retry a write after a lost connection. It may already have been applied.
try {
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    if (!line.trim()) continue
    const message = JSON.parse(line)
    try {
      const reply = await exchange(message)
      if (reply) process.stdout.write(JSON.stringify(reply) + '\n')
    } catch (error) {
      if (message.id !== undefined) {
        const detail = error.message.startsWith('Yuriful HTTP ') ? error.message : 'Could not confirm the Yuriful response. Check the board before retrying.'
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: detail } }) + '\n')
      }
    }
  }
} finally {
  if (headers['mcp-session-id']) await exchange().catch(() => {})
}
