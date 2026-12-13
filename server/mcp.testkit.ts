/// <reference types="node" />
/**
 * Hand-written JSON-RPC 2.0 over stdio test harness for `node server/yuriful.mjs <folder> mcp`
 * (agent canvas, Slice 4 step 4d).
 *
 * Intentionally does NOT import `@modelcontextprotocol/sdk`: the tests must prove that a client
 * speaking only the raw newline-delimited JSON-RPC 2.0 MCP stdio protocol can use Yuriful's tools.
 */
import { spawn, spawnSync } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { run } from './readingCommand.ts'
import { REPO_ROOT, YURIFUL_MJS } from './readingCommand.testkit.ts'

export interface JsonRpcError {
  code: number
  message: string
  data?: unknown
}

export interface JsonRpcResponse {
  jsonrpc: string
  id: number | string | null
  result?: unknown
  error?: JsonRpcError
}

export interface LineParseError {
  line: string
  message: string
}

export interface McpExitOutcome {
  code: number | null
  signal: NodeJS.Signals | null
  timedOut: boolean
  rawStdout: string
  rawStderr: string
  stdoutLines: readonly string[]
  parseErrors: readonly LineParseError[]
}

export interface McpProcess {
  /** Sends one raw JSON-RPC message object followed by `\n`. */
  send(message: Record<string, unknown>): void
  /** Sends a JSON-RPC request and resolves with the response carrying the same `id`. */
  request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<JsonRpcResponse>
  /** Sends a JSON-RPC notification (no `id`). */
  notify(method: string, params?: Record<string, unknown>): void
  /** Runs the MCP `initialize` handshake and sends `notifications/initialized`. */
  initialize(timeoutMs?: number): Promise<JsonRpcResponse>
  /** Waits for the child process to exit on its own without closing stdin. */
  waitForExit(timeoutMs?: number): Promise<McpExitOutcome>
  /** Closes stdin and waits for the child process to exit cleanly. */
  closeInputAndWait(timeoutMs?: number): Promise<McpExitOutcome>
  /** Force-terminates the child process if still running; safe to call repeatedly. */
  kill(): Promise<void>
  getRawStdout(): string
  getRawStderr(): string
  getStdoutLines(): readonly string[]
  getParseErrors(): readonly LineParseError[]
}

interface PendingRequest {
  method: string
  resolve: (response: JsonRpcResponse) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function forceKillTree(child: ChildProcessWithoutNullStreams): void {
  if (child.pid === undefined) return
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' })
    } catch {
      /* best-effort tree kill on Windows */
    }
  } else {
    try {
      process.kill(child.pid, 'SIGKILL')
    } catch {
      /* already exited */
    }
  }
}

type Exit = { code: number | null; signal: NodeJS.Signals | null }

// Tool behaviour uses the CLI's own streams. Keep real pipes for process exit,
// clean stdout, and the live connection between two processes.
function streamSession(folder: string) {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const closed = run([folder, 'mcp'], {
    input: stdin, output: stdout,
    out: (text) => stdout.write(text),
    err: (text) => stderr.write(text),
  }).then((code): Exit => ({ code, signal: null }))
  return { stdin, stdout, stderr, closed, kill: () => stdin.end() }
}

function processSession(folder: string) {
  const child = spawn(process.execPath, [YURIFUL_MJS, folder, 'mcp'], {
    cwd: REPO_ROOT,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })

  const closed = new Promise<Exit>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve({ code, signal }))
  })
  child.stdin.on('error', () => { /* the close handler reports early exits */ })
  return {
    stdin: child.stdin, stdout: child.stdout, stderr: child.stderr, closed,
    kill: () => {
      child.stdin.destroy()
      forceKillTree(child)
    },
  }
}

/** Parse newline-delimited JSON-RPC identically for either transport. */
export function startMcpServer(folder: string, mode: 'process' | 'streams' = 'process'): McpProcess {
  const session = mode === 'process' ? processSession(folder) : streamSession(folder)
  const outChunks: Buffer[] = []
  const errChunks: Buffer[] = []
  const stdoutLines: string[] = []
  const parseErrors: LineParseError[] = []
  const pending = new Map<number, PendingRequest>()
  const decoder = new StringDecoder('utf8')

  let lineBuffer = ''
  let nextId = 1
  let exited = false
  let exitResult: { code: number | null; signal: NodeJS.Signals | null } | null = null

  const getRawStdout = () => Buffer.concat(outChunks).toString('utf8')
  const getRawStderr = () => Buffer.concat(errChunks).toString('utf8')

  const rejectAllPending = (reason: string) => {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer)
      pending.delete(id)
      entry.reject(
        new Error(
          `${reason} (waiting for id=${id} method=${entry.method})\nstdout: ${JSON.stringify(getRawStdout())}\nstderr: ${JSON.stringify(getRawStderr())}`,
        ),
      )
    }
  }

  const handleCompleteLine = (line: string) => {
    stdoutLines.push(line)
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      parseErrors.push({ line, message })
      rejectAllPending(`Non-JSON line on stdout: ${JSON.stringify(line)} (${message})`)
      return
    }

    if (!isRecord(parsed)) {
      parseErrors.push({ line, message: 'JSON value is not an object' })
      rejectAllPending(`Non-object JSON line on stdout: ${JSON.stringify(line)}`)
      return
    }

    if (typeof parsed.id === 'number' && pending.has(parsed.id)) {
      const entry = pending.get(parsed.id)!
      clearTimeout(entry.timer)
      pending.delete(parsed.id)
      entry.resolve(parsed as unknown as JsonRpcResponse)
    }
  }

  session.stdout.on('data', (chunk: Buffer) => {
    outChunks.push(chunk)
    lineBuffer += decoder.write(chunk)
    let newlineAt = lineBuffer.indexOf('\n')
    while (newlineAt !== -1) {
      const line = lineBuffer.slice(0, newlineAt)
      lineBuffer = lineBuffer.slice(newlineAt + 1)
      handleCompleteLine(line)
      newlineAt = lineBuffer.indexOf('\n')
    }
  })

  session.stderr.on('data', (chunk: Buffer) => {
    errChunks.push(chunk)
  })

  const exitPromise = session.closed.then((result) => {
    exited = true
    exitResult = result
    const tail = lineBuffer + decoder.end()
    lineBuffer = ''
    if (tail.length > 0) handleCompleteLine(tail)
    rejectAllPending(`MCP server exited early (code=${String(result.code)}, signal=${String(result.signal)})`)
    return result
  }, (err: Error) => {
    exited = true
    rejectAllPending(`MCP server failed: ${err.message}`)
    throw err
  })
  // Prevent Node unhandledRejection if the child fails to spawn before waitForExit/kill attaches.
  exitPromise.catch(() => undefined)

  const send = (message: Record<string, unknown>): void => {
    if (exited) {
      throw new Error(
        `Cannot write to exited MCP server (code=${String(exitResult?.code)}, stderr=${JSON.stringify(getRawStderr())})`,
      )
    }
    session.stdin.write(`${JSON.stringify(message)}\n`, 'utf8')
  }

  const request = (method: string, params?: Record<string, unknown>, timeoutMs = 20_000): Promise<JsonRpcResponse> => {
    const id = nextId++
    return new Promise<JsonRpcResponse>((resolve, reject) => {
      if (exited) {
        reject(
          new Error(
            `MCP server already exited before ${method} (code=${String(exitResult?.code)}, stderr=${JSON.stringify(getRawStderr())})`,
          ),
        )
        return
      }
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(
          new Error(
            `Timed out after ${timeoutMs}ms waiting for ${method} (id=${id})\nstdout: ${JSON.stringify(getRawStdout())}\nstderr: ${JSON.stringify(getRawStderr())}`,
          ),
        )
      }, timeoutMs)

      pending.set(id, { method, resolve, reject, timer })
      try {
        send({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) })
      } catch (err) {
        clearTimeout(timer)
        pending.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  const notify = (method: string, params?: Record<string, unknown>): void => {
    send({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) })
  }

  const initialize = async (timeoutMs = 20_000): Promise<JsonRpcResponse> => {
    const response = await request(
      'initialize',
      {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'yuriful-mcp-test', version: '0.0.1' },
      },
      timeoutMs,
    )
    notify('notifications/initialized')
    return response
  }

  const waitForExit = async (timeoutMs = 15_000): Promise<McpExitOutcome> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const outcome = await Promise.race([
      exitPromise.then((r) => ({ ...r, timedOut: false as const })),
      new Promise<{ code: null; signal: null; timedOut: true }>((resolve) => {
        timer = setTimeout(() => resolve({ code: null, signal: null, timedOut: true }), timeoutMs)
      }),
    ])
    if (timer) clearTimeout(timer)
    return {
      ...outcome,
      rawStdout: getRawStdout(),
      rawStderr: getRawStderr(),
      stdoutLines: [...stdoutLines],
      parseErrors: [...parseErrors],
    }
  }

  const closeInputAndWait = async (timeoutMs = 10_000): Promise<McpExitOutcome> => {
    if (!exited && !session.stdin.writableEnded) {
      session.stdin.end()
    }
    return waitForExit(timeoutMs)
  }

  const kill = async (): Promise<void> => {
    rejectAllPending('MCP server killed by test cleanup')
    if (exited) return
    session.kill()
    await Promise.race([
      exitPromise.catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
    ])
  }

  return {
    send,
    request,
    notify,
    initialize,
    waitForExit,
    closeInputAndWait,
    kill,
    getRawStdout,
    getRawStderr,
    getStdoutLines: () => [...stdoutLines],
    getParseErrors: () => [...parseErrors],
  }
}
