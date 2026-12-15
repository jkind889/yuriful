/// <reference types="node" />
/**
 * The agent tools over the Model Context Protocol (agent canvas Slice 4, step 4d: R40 and R41 in
 * docs/agent-canvas-slice-4-plan.md; Slice 6 plan, rules L8 and L11). Hands `TOOLS` and `callTool`
 * from `readingTools.ts` to the protocol's own library, `@modelcontextprotocol/sdk`, over standard
 * input and output: a tool that is not one of the nine gets what `callTool` gives, and a tool that
 * gives a picture answers with an image block after its text.
 *
 * It uses only the library's part that reads and writes one message a line on the streams it is
 * given. No port is opened. Once the client has introduced itself, it keeps a link open to the Yuriful
 * running on the folder, if any, named after the client (`startAgentLink`), so the open tabs' headers
 * say "Codex connected"; the live tools name the client too, so the headers pulse. The library is
 * loaded when `serve` is called, not when this file is, so that the command's other words do not
 * wait for it. It is required from the package's own Node build, since `readingCommand.ts` is loaded
 * through Vite's module runner, which has closed by the time `serve` runs.
 */
import { createRequire } from 'node:module'
import type { Readable, Writable } from 'node:stream'
import type * as ServerModule from '@modelcontextprotocol/sdk/server/index.js'
import type * as StdioModule from '@modelcontextprotocol/sdk/server/stdio.js'
import type * as TypesModule from '@modelcontextprotocol/sdk/types.js'
import { newId } from '../src/model/id.ts'
import { startAgentLink } from './liveReading.ts'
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

  let agent: string | undefined
  // A33: every proposal of this session carries one run.
  const run = newId()
  let link = null as { close(): void } | null
  server.oninitialized = () => {
    agent = server.getClientVersion()?.name
    link ??= startAgentLink(folder, agent ?? '')
  }

  const answering = new Set<Promise<unknown>>()
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: TOOLS.map((t) => ({ ...t, inputSchema: { ...t.inputSchema } })) }))
  server.setRequestHandler(CallToolRequestSchema, (request) => {
    const call = callTool(folder, request.params.name, request.params.arguments, { agent: agent ?? 'Agent', run }).then(({ text, isError, image, pins }) => ({
      content: [{ type: 'text' as const, text }, ...(image ? [{ type: 'image' as const, data: image.data, mimeType: image.mimeType }] : []),
        ...(pins ?? []).flatMap(pin => [
          { type: 'text' as const, text: (pin.outside ? 'Outside crop: ' : 'Pin: ') + pin.words },
          { type: 'image' as const, data: pin.data, mimeType: pin.mimeType },
        ]),
      ],
      isError,
    }))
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
  link?.close()
  await new Promise<void>((resolve) => setImmediate(resolve))
  await server.close()
  await new Promise<void>((resolve) => output.write('', () => resolve()))
}
