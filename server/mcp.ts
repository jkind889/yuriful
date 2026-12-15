/// <reference types="node" />
/**
 * The agent tools over the Model Context Protocol (agent canvas Slice 4, step 4d: R40 and R41 in
 * docs/agent-canvas-slice-4-plan.md). Hands `TOOLS` and `callTool` from `readingTools.ts` to the
 * protocol's own library, `@modelcontextprotocol/sdk`, over standard input and output, and adds no
 * rule of its own: a tool that is not one of the five gets what `callTool` gives.
 *
 * It uses only the library's part that reads and writes one message a line on the streams it is
 * given: no port is opened and nothing is fetched. The library is loaded when `serve` is called, not
 * when this file is, so that the command's other words do not wait for it. It is required from the
 * package's own Node build, since `readingCommand.ts` is loaded through Vite's module runner, which
 * has closed by the time `serve` runs.
 */
import { createRequire } from 'node:module'
import type { Readable, Writable } from 'node:stream'
import type * as ServerModule from '@modelcontextprotocol/sdk/server/index.js'
import type * as StdioModule from '@modelcontextprotocol/sdk/server/stdio.js'
import type * as TypesModule from '@modelcontextprotocol/sdk/types.js'
import { TOOLS, callTool } from './readingTools.ts'

export interface Streams {
  /** Where the client's messages come from; the server stops when it ends. */
  input: Readable
  /** Where the protocol's messages go, and nothing else. */
  output: Writable
  /** Where anything that goes wrong is told, one line each. */
  err: (text: string) => void
}

const require = createRequire(import.meta.url)

/**
 * Serves the agent tools on the folder, already checked to be Yuriful's, until `input` ends. Gives
 * back once every call that had arrived has been answered and the answers are written.
 */
export async function serve(folder: string, { input, output, err }: Streams): Promise<void> {
  const { Server } = require('@modelcontextprotocol/sdk/server/index.js') as typeof ServerModule
  const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js') as typeof StdioModule
  const { CallToolRequestSchema, ListToolsRequestSchema } = require('@modelcontextprotocol/sdk/types.js') as typeof TypesModule
  const { version } = require('../package.json') as { version: string }

  const server = new Server({ name: 'yuriful', version }, { capabilities: { tools: {} } })
  server.onerror = (e) => err(`Yuriful's agent tools: ${e.message}\n`)

  const answering = new Set<Promise<unknown>>()
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: TOOLS.map((t) => ({ ...t, inputSchema: { ...t.inputSchema } })) }))
  server.setRequestHandler(CallToolRequestSchema, (request) => {
    const call = callTool(folder, request.params.name, request.params.arguments).then(({ text, isError }) => ({ content: [{ type: 'text' as const, text }], isError }))
    answering.add(call)
    void call.finally(() => answering.delete(call))
    return call
  })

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
