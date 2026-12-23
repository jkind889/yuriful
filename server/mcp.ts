/// <reference types="node" />
/**
 * Local stdio and the opt-in private Mac transport share the same tools.
 * Load the SDK lazily from its Node build so the CLI can use it after Vite's
 * module runner closes. Each initialized client has its own live agent link.
 */
import { createRequire } from 'node:module'
import type { Readable, Writable } from 'node:stream'
import type * as ServerModule from '@modelcontextprotocol/sdk/server/index.js'
import type * as StdioModule from '@modelcontextprotocol/sdk/server/stdio.js'
import type * as TypesModule from '@modelcontextprotocol/sdk/types.js'
import { newId } from '../src/model/id.ts'
import { startAgentLink } from './liveReading.ts'
import type { TakeVideo } from './agentInbox.ts'
import { macImages } from './macImages.ts'
import { TOOLS, callTool, remoteTools } from './readingTools.ts'

export interface Streams {
  /** Where the client's messages come from; the server stops when it ends. */
  input: Readable
  /** Where the protocol's messages go, and nothing else. */
  output: Writable
  /** Where anything that goes wrong is told, one line each. */
  err: (text: string) => void
}

const require = createRequire(import.meta.url)

/** One client per session, with its own agent link and proposal run. */
export function toolSession(folder: string, remote: boolean, takeVideo?: TakeVideo) {
  const { Server } = require('@modelcontextprotocol/sdk/server/index.js') as typeof ServerModule
  const { CallToolRequestSchema, ListToolsRequestSchema } = require('@modelcontextprotocol/sdk/types.js') as typeof TypesModule
  const { version } = require('../package.json') as { version: string }

  const server = new Server({ name: 'yuriful', version }, { capabilities: { tools: {} } })

  let agent: string | undefined
  // A33: every proposal of this session carries one run.
  const run = newId()
  let link = null as { close(): void } | null
  server.oninitialized = () => {
    agent = server.getClientVersion()?.name
    link ??= startAgentLink(folder, agent ?? '')
  }
  server.onclose = () => link?.close()

  const answering = new Set<Promise<unknown>>()
  server.setRequestHandler(ListToolsRequestSchema, request => {
    const tools = remote ? remoteTools(request.params?._meta?.['yuriful/mac'] === true) : TOOLS
    return { tools: tools.map((t) => ({ ...t, inputSchema: { ...t.inputSchema } })) }
  })
  server.setRequestHandler(CallToolRequestSchema, (request) => {
    const uploads = remote ? macImages(request.params._meta?.['yuriful/images']) : undefined
    const call = callTool(folder, request.params.name, request.params.arguments, { agent: agent ?? 'Agent', run, ...(remote && { remote, uploads, takeVideo }) }).then(({ text, isError, image, pins, stills }) => ({
      content: [{ type: 'text' as const, text }, ...(image ? [{ type: 'image' as const, data: image.data, mimeType: image.mimeType }] : []),
        ...(stills ?? []).flatMap(still => [
          { type: 'text' as const, text: still.label },
          { type: 'image' as const, data: still.data, mimeType: still.mimeType },
        ]),
        ...(pins ?? []).flatMap(pin => [
          { type: 'text' as const, text: (pin.outside ? 'Annotation outside crop: ' : 'Annotation: ') + pin.words },
          { type: 'image' as const, data: pin.data, mimeType: pin.mimeType },
        ]),
      ],
      isError,
    }))
    answering.add(call)
    const done = () => answering.delete(call)
    void call.then(done, done)
    return call
  })

  return { server, answering }
}

/** Wait for all replies before closing a local client's output. */
export async function serve(folder: string, { input, output, err }: Streams): Promise<void> {
  const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js') as typeof StdioModule
  const { server, answering } = toolSession(folder, false)
  server.onerror = (e) => err(`Yuriful's agent tools: ${e.message}\n`)
  const ended = new Promise<void>((resolve) => {
    input.once('end', resolve)
    input.once('close', resolve)
    input.once('error', () => resolve())
  })
  await server.connect(new StdioServerTransport(input, output))
  await ended
  // Every call that came in before the end is answered, and its answer handed to `output`.
  while (answering.size > 0) await Promise.allSettled([...answering])
  await new Promise<void>((resolve) => setImmediate(resolve))
  await server.close()
  await new Promise<void>((resolve) => output.write('', () => resolve()))
}
