/// <reference types="node" />
/**
 * The test harness of the Slice 2 plan ("The test harness"): the real vault server on a folder and
 * a port the system chooses, bound to 127.0.0.1. Node only; never the owner's port or folders.
 *
 * `stopAfter(step)` makes the next save stop the server after that step as if the process had died
 * there: the listening socket and every connection are dropped at once, the save never answers,
 * nothing is tidied up, and the running mark stays on disk for the next start to find.
 *
 * Which board a test means (Slice 3 plan, step 3a): `store(board)` and `history(board)` name a board
 * file. Without one they mean the test's own board, the first board file in name order that is not
 * one of the two other boards of the recording (`otherBoards.ts`), or a new board when there is none,
 * so a test means the same board whether or not those two sort before its own.
 */
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createVaultHandler } from '../../../server/handler.ts'
import { readHistory, Vault } from '../../../server/vault.ts'
import type { SaveStep } from '../../../server/vault.ts'
import type { BoardStore } from '../boardStore.ts'
import { firstInNameOrder, HttpBoardStore } from '../httpBoardStore.ts'
import type { BoardChoice } from '../httpBoardStore.ts'
import type { HistoryLine } from '../vaultApi.ts'
import { isOtherBoardFile, ownBoardFile } from './otherBoards.ts'

/** The test's own board in a folder's list: the first in name order that is not one of the two other boards. */
export const ownBoardChoice: BoardChoice = (rows) => firstInNameOrder(rows.filter((r) => !isOtherBoardFile(r.file)))

export type { HistoryLine } from '../vaultApi.ts'

export interface VaultHarness {
  folder: string
  url: string
  token: string
  store(board?: string): BoardStore
  stop(): Promise<void>
  start(): Promise<void>
  stopAfter(step: SaveStep): void
  history(board?: string): Promise<HistoryLine[]>
  device: string
}

export async function startVault(folder?: string, opts?: { device?: string; now?: () => number; busyWaitMs?: number }): Promise<VaultHarness> {
  const dir = folder ?? fs.mkdtempSync(path.join(os.tmpdir(), 'yuriful-vault-'))
  let server: http.Server | null = null
  let vault: Vault | null = null
  let closed: Promise<void> = Promise.resolve()
  let port = 0
  let armed: SaveStep | null = null

  const dropServer = () => {
    const s = server
    server = null
    if (!s) return
    closed = new Promise((resolve) => s.close(() => resolve()))
    s.closeAllConnections()
  }

  const onStep = (step: SaveStep): void | Promise<never> => {
    if (armed !== step) return
    armed = null
    vault?.abandon()
    vault = null
    dropServer()
    return new Promise<never>(() => {}) // the save goes no further, as in a process that died
  }

  async function start(): Promise<void> {
    if (server) throw new Error('This vault is already running.')
    await closed
    const v = await Vault.open(dir, { device: opts?.device, now: opts?.now, busyWaitMs: opts?.busyWaitMs, onStep })
    const handler = createVaultHandler(v)
    const s = http.createServer((req, res) => {
      res.setHeader('Connection', 'close') // a restarted server is never reached through a connection of the one before
      handler(req, res)
    })
    try {
      await new Promise<void>((resolve, reject) => {
        s.once('error', reject)
        s.listen(port, '127.0.0.1', () => resolve())
      })
    } catch (e) {
      v.close()
      throw e
    }
    port = (s.address() as AddressInfo).port
    v.announce(port)
    server = s
    vault = v
  }

  await start()
  const first = vault as Vault | null
  if (!first) throw new Error('The vault did not start.')
  const url = `http://127.0.0.1:${port}`
  return {
    folder: dir,
    url,
    token: first.token,
    device: first.device,
    store: (board) => new HttpBoardStore({ baseUrl: url, token: first.token, board: board ?? ownBoardChoice }),
    async stop() {
      const v = vault
      vault = null
      dropServer()
      await closed
      await v?.idle() // a save already under way finishes, as it would when Yuriful is closed
      v?.close()
    },
    start,
    stopAfter(step) {
      armed = step
    },
    async history(board) {
      const file = board ?? ownBoardFile(dir)
      if (file === null) return []
      return vault ? vault.history(file) : readHistory(dir, first.device, file)
    },
  }
}
