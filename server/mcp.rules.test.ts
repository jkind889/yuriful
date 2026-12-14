// @vitest-environment node
/// <reference types="node" />
/**
 * End-to-end protocol rules for `node server/yuriful.mjs <folder> mcp` (agent canvas, Slice 4
 * step 4d: docs/agent-canvas-slice-4-plan.md, rules R25, R26, R28, R29, R40, and "Agent tools
 * (step 4d)" under "Fixed for the tests").
 *
 * The same JSON-RPC client drives isolated streams for the tool checks and
 * a separate process for tool metadata, stdout, refusal and EOF checks.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { makeCaption, makeDoc, makeFrame, makeImage, makeText, makeWire } from '../src/model/reading/reading.testkit.ts'
import { imageFileName } from '../src/model/vaultNames.ts'
import { isRecord, startMcpServer } from './mcp.testkit.ts'
import type { McpProcess } from './mcp.testkit.ts'
import {
  createTempDir, removeDirQuietly, snapshotFolderWithMtimes, writeVaultAsset, writeVaultBoard,
} from './readingCommand.testkit.ts'
import { CONTENT_NOTICE, TOOLS, callTool } from './readingTools.ts'

const tempDirs: string[] = []
const startedServers: McpProcess[] = []

function makeTempDir(prefix = 'yuriful-mcp-'): string {
  const dir = createTempDir(prefix)
  tempDirs.push(dir)
  return dir
}

function launchMcp(folder: string, mode: 'streams' | 'process' = 'streams'): McpProcess {
  const server = startMcpServer(folder, mode)
  startedServers.push(server)
  return server
}

afterEach(async () => {
  for (const server of startedServers.splice(0)) {
    await server.kill()
  }
  for (const dir of tempDirs.splice(0).reverse()) {
    removeDirQuietly(dir)
  }
})

/** Builds a small vault (with no `.yuriful/` folder) holding frames, a photo with caption, a wire and notes. */
function makeMcpVault(vaultDir: string): void {
  const coverFile = imageFileName({ id: 'asset-cover', name: 'blonde-cover.jpg', type: 'image/jpeg' })
  writeVaultAsset(vaultDir, coverFile)

  const docA = makeDoc({
    title: 'Blonde review',
    frames: [
      makeFrame('f-sleeves', { name: 'Sleeves', left: 0, top: 0, width: 420, height: 460 }),
      makeFrame('f-notes', { name: 'Notes', left: 0, top: 700, width: 420, height: 300 }),
    ],
    objects: [
      makeImage('im-cover', { assetId: 'asset-cover', frameId: 'f-sleeves', left: 20, top: 20 }),
      makeCaption('cp-cover', 'im-cover', 'Warm grain on the sleeve', { frameId: 'f-sleeves', left: 20, top: 200 }),
      makeText('tx-sleeve', 'No title on the front', { frameId: 'f-sleeves', left: 20, top: 340 }),
      makeText('tx-note', 'Quiet orange\nmatte grain', { frameId: 'f-notes', left: 20, top: 740 }),
    ],
    wires: [makeWire('w-1', 'f-sleeves', 'f-notes')],
  })

  const docB = makeDoc({
    title: 'Autumn sleeves',
    objects: [makeText('tx-autumn', 'Warm grain in autumn light', { left: 20, top: 20 })],
  })

  writeVaultBoard(vaultDir, 'Blonde review.board.jsonl', docA, { id: 'b-blonde', mtimeMs: Date.UTC(2026, 11, 6, 15, 0, 0) })
  writeVaultBoard(vaultDir, 'Autumn sleeves.board.jsonl', docB, { id: 'b-autumn', mtimeMs: Date.UTC(2026, 11, 6, 12, 0, 0) })
}

describe('MCP protocol: node server/yuriful.mjs <folder> mcp', () => {
  it('R40: initialize names the server "yuriful" with tools capability, and tools/list matches TOOLS', async () => {
    const dir = makeTempDir('yuriful-mcp-init-')
    makeMcpVault(dir)
    const server = launchMcp(dir)

    const initRes = await server.initialize()
    expect(initRes.jsonrpc).toBe('2.0')
    expect(initRes.error).toBeUndefined()
    expect(isRecord(initRes.result)).toBe(true)
    if (!isRecord(initRes.result)) return

    expect(typeof initRes.result.protocolVersion).toBe('string')
    expect((initRes.result.protocolVersion as string).length).toBeGreaterThan(0)
    expect(isRecord(initRes.result.serverInfo)).toBe(true)
    if (isRecord(initRes.result.serverInfo)) {
      expect(initRes.result.serverInfo.name).toBe('yuriful')
    }
    expect(isRecord(initRes.result.capabilities)).toBe(true)
    if (isRecord(initRes.result.capabilities)) {
      expect(isRecord(initRes.result.capabilities.tools)).toBe(true)
    }

    const listRes = await server.request('tools/list', {})
    expect(listRes.jsonrpc).toBe('2.0')
    expect(listRes.error).toBeUndefined()
    expect(isRecord(listRes.result)).toBe(true)
    if (!isRecord(listRes.result)) return

    const wireTools = listRes.result.tools
    expect(Array.isArray(wireTools)).toBe(true)
    if (!Array.isArray(wireTools)) return
    expect(wireTools).toHaveLength(TOOLS.length)

    const byName = new Map<string, Record<string, unknown>>()
    for (const item of wireTools) {
      expect(isRecord(item)).toBe(true)
      if (!isRecord(item) || typeof item.name !== 'string') continue
      byName.set(item.name, item)
    }
    expect(new Set(byName.keys())).toEqual(new Set(TOOLS.map((t) => t.name)))

    for (const expected of TOOLS) {
      const actual = byName.get(expected.name)
      expect(actual, `tool ${expected.name} present in tools/list`).toBeDefined()
      if (!actual) continue

      expect(actual.description, `${expected.name} description`).toBe(expected.description)
      expect(isRecord(actual.inputSchema), `${expected.name} inputSchema is object`).toBe(true)
      const expectedSchema = expected.inputSchema as unknown
      if (!isRecord(actual.inputSchema) || !isRecord(expectedSchema)) continue

      expect(actual.inputSchema.type, `${expected.name} schema type`).toBe(expectedSchema.type)
      expect(actual.inputSchema.properties ?? {}, `${expected.name} schema properties`).toEqual(
        expectedSchema.properties ?? {},
      )
      expect(actual.inputSchema.required ?? [], `${expected.name} schema required`).toEqual(
        expectedSchema.required ?? [],
      )
    }

    const exit = await server.closeInputAndWait()
    expect(exit.timedOut).toBe(false)
  }, 30_000)

  it('Hints: every tool in tools/list but the twelve write tools (propose_changes, follow_up, create_board, claim_request, answer_request, ask_question, claim_images, describe_image, list_inbox, capture, sort_inbox, propose_capture) carries annotations exactly { readOnlyHint: true, openWorldHint: false } (propose_changes: readOnlyHint false; create_board, list_inbox and capture: readOnlyHint false, openWorldHint true), and its name, description and inputSchema are TOOLS’s', async () => {
    const dir = makeTempDir('yuriful-mcp-hint-')
    makeMcpVault(dir)
    const server = launchMcp(dir, 'process')
    await server.initialize()

    const listRes = await server.request('tools/list', {})
    expect(listRes.error).toBeUndefined()
    expect(isRecord(listRes.result)).toBe(true)
    if (!isRecord(listRes.result)) return
    const wireTools = listRes.result.tools
    expect(Array.isArray(wireTools)).toBe(true)
    if (!Array.isArray(wireTools)) return
    expect(wireTools).toHaveLength(24)
    expect(wireTools.map((t: unknown) => (isRecord(t) ? t.name : undefined))).toEqual(TOOLS.map((t) => t.name))

    for (const [i, expected] of TOOLS.entries()) {
      // Exactly these four fields: no other hint inside annotations, and no title beside them.
      expect(wireTools[i], `${expected.name} as tools/list gives it`).toStrictEqual({
        name: expected.name,
        description: expected.description,
        inputSchema: expected.inputSchema,
        annotations: { readOnlyHint: !['propose_changes', 'follow_up', 'create_board', 'claim_request', 'answer_request', 'ask_question', 'claim_images', 'describe_image', 'list_inbox', 'capture', 'sort_inbox', 'propose_capture'].includes(expected.name), openWorldHint: expected.name === 'create_board' || expected.name === 'capture' || expected.name === 'list_inbox' },
      })
    }

    const exit = await server.closeInputAndWait()
    expect(exit.timedOut).toBe(false)
  }, 30_000)

  it('R40: tools/call for list_boards and read_item return one text item matching callTool with isError absent or false', async () => {
    const dir = makeTempDir('yuriful-mcp-call-')
    makeMcpVault(dir)
    const server = launchMcp(dir)
    await server.initialize()

    const calls: ReadonlyArray<[string, string, Record<string, unknown>]> = [
      ['list_boards', 'list_boards', {}],
      ['read_item with board and frame', 'read_item', { board: 'Blonde review', item: 'Sleeves' }],
    ]

    for (const [label, name, args] of calls) {
      const expected = await callTool(dir, name, args)
      expect(expected.isError, `${label}: callTool succeeds`).toBe(false)

      const res = await server.request('tools/call', { name, arguments: args })
      expect(res.jsonrpc, `${label}: jsonrpc 2.0`).toBe('2.0')
      expect(res.error, `${label}: no protocol error`).toBeUndefined()
      expect(isRecord(res.result), `${label}: result object`).toBe(true)
      if (!isRecord(res.result)) continue

      expect(res.result.isError === undefined || res.result.isError === false, `${label}: isError absent or false`).toBe(true)
      expect(Array.isArray(res.result.content), `${label}: content array`).toBe(true)
      if (!Array.isArray(res.result.content)) continue
      expect(res.result.content, `${label}: single content item`).toHaveLength(1)
      expect(res.result.content[0], `${label}: exact text content`).toEqual({
        type: 'text',
        text: expected.text,
      })
    }

    const exit = await server.closeInputAndWait()
    expect(exit.timedOut).toBe(false)
  }, 30_000)

  it('R40, R25: tools/call with a board that is not there returns isError true and the refusal text, not a protocol error', async () => {
    const dir = makeTempDir('yuriful-mcp-missing-')
    makeMcpVault(dir)
    const server = launchMcp(dir)
    await server.initialize()

    const expected = await callTool(dir, 'read_board', { board: 'No such board' })
    expect(expected.isError).toBe(true)

    const res = await server.request('tools/call', {
      name: 'read_board',
      arguments: { board: 'No such board' },
    })
    expect(res.jsonrpc).toBe('2.0')
    expect(res.error).toBeUndefined()
    expect(isRecord(res.result)).toBe(true)
    if (!isRecord(res.result)) return

    expect(res.result.isError).toBe(true)
    expect(Array.isArray(res.result.content)).toBe(true)
    if (!Array.isArray(res.result.content)) return
    expect(res.result.content).toHaveLength(1)
    expect(res.result.content[0]).toEqual({
      type: 'text',
      text: expected.text,
    })

    const exit = await server.closeInputAndWait()
    expect(exit.timedOut).toBe(false)
  }, 30_000)

  it('R40: tools/call of a tool that is not one of the ten returns a result with isError true and the sentence callTool gives, not a protocol error', async () => {
    const dir = makeTempDir('yuriful-mcp-unknown-')
    makeMcpVault(dir)
    const server = launchMcp(dir)
    await server.initialize()

    const expected = await callTool(dir, 'delete_board', { board: 'Blonde review' })
    expect(expected.isError).toBe(true)

    const res = await server.request('tools/call', {
      name: 'delete_board',
      arguments: { board: 'Blonde review' },
    })
    expect(res.jsonrpc).toBe('2.0')

    // Settled ("Settled while the tests of 4d were written"): the agent gets what `callTool` gives,
    // a result with `isError` true and the sentence; `server/mcp.ts` adds no rule of its own.
    expect(res.error).toBeUndefined()
    expect(isRecord(res.result)).toBe(true)
    if (!isRecord(res.result)) return
    expect(res.result.isError).toBe(true)
    expect(res.result.content).toEqual([{ type: 'text', text: expected.text }])
    expect(expected.text.startsWith(`${CONTENT_NOTICE}\n\n`)).toBe(true)
    expect(expected.text.slice(CONTENT_NOTICE.length + 2).trim().length).toBeGreaterThan(0)

    const exit = await server.closeInputAndWait()
    expect(exit.timedOut).toBe(false)
  }, 30_000)

  it('R40, R28: stdout carries only JSON-RPC messages from byte zero, closing stdin exits cleanly, and the folder is unchanged', async () => {
    const dir = makeTempDir('yuriful-mcp-stdout-r28-')
    makeMcpVault(dir)
    expect(fs.existsSync(path.join(dir, '.yuriful'))).toBe(false)
    const before = snapshotFolderWithMtimes(dir)

    const server = launchMcp(dir, 'process')
    await server.initialize()
    await server.request('tools/list', {})
    await server.request('tools/call', { name: 'list_boards', arguments: {} })
    await server.request('tools/call', { name: 'read_item', arguments: { board: 'Blonde review', item: 'Sleeves' } })
    await server.request('tools/call', { name: 'find', arguments: { query: 'warm grain' } })
    await server.request('tools/call', { name: 'read_board', arguments: { board: 'Ghost' } })

    // OPEN: Closing stdin ends the MCP server cleanly with exit code 0 and no signal.
    const exit = await server.closeInputAndWait()
    expect(exit.timedOut).toBe(false)
    expect(exit.signal).toBeNull()
    expect(exit.code).toBe(0)

    // Every single line on stdout from its first byte must parse as one JSON-RPC 2.0 message.
    expect(exit.parseErrors).toEqual([])
    expect(exit.rawStdout.length).toBeGreaterThan(0)
    expect(exit.rawStdout.startsWith('{')).toBe(true)
    expect(exit.rawStdout.endsWith('\n')).toBe(true)
    expect(exit.rawStdout.includes('\r')).toBe(false)

    const lines = exit.rawStdout.slice(0, -1).split('\n')
    expect(lines.length).toBeGreaterThanOrEqual(6)
    for (const line of lines) {
      expect(line.length).toBeGreaterThan(0)
      const parsed: unknown = JSON.parse(line)
      expect(isRecord(parsed)).toBe(true)
      if (isRecord(parsed)) {
        expect(parsed.jsonrpc).toBe('2.0')
      }
    }

    expect(snapshotFolderWithMtimes(dir)).toBe(before)
    expect(fs.existsSync(path.join(dir, '.yuriful'))).toBe(false)
  }, 30_000)

  it('R29, R28: a folder that is not Yuriful’s exits with code 1, prints R29 on stderr, nothing on stdout, and writes nothing', async () => {
    const parent = makeTempDir('yuriful-mcp-r29-')
    const notVault = path.join(parent, 'Plain Folder')
    fs.mkdirSync(notVault)
    fs.writeFileSync(path.join(notVault, 'notes.txt'), 'keep untouched\n', 'utf8')
    const before = snapshotFolderWithMtimes(notVault)

    // Start without closing stdin: must refuse at startup before speaking any protocol.
    const server = launchMcp(notVault, 'process')
    const exit = await server.waitForExit(15_000)

    expect(exit.timedOut).toBe(false)
    expect(exit.code).toBe(1)
    expect(exit.rawStdout).toBe('')
    expect(exit.rawStderr).toBe('Plain Folder is not a Yuriful folder.\n')
    expect(exit.rawStderr.includes('\r')).toBe(false)
    expect(snapshotFolderWithMtimes(notVault)).toBe(before)
  }, 30_000)
})
