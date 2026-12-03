/**
 * Where the app saves, chosen once as it starts (agent canvas, Slice 2 plan, "The tab and the
 * command (2c)", points 6 to 8): one question to its own address, `GET /api/vault`.
 *
 * - A vault's answer: the board is kept in that vault (`HttpBoardStore`), and only in that folder:
 *   the store keeps the folder's key from this answer for as long as the page lives (rule 28a).
 * - An answer that is not a vault's (the plain development server of `npm run dev`): the browser's
 *   own storage, exactly as before.
 * - No answer, or a vault that refused or failed to answer: nothing is opened from anywhere, so a
 *   browser's own older board never opens, editable, in place of the vault's.
 */
import type { BoardStore } from './boardStore.ts'
import { IndexedDbBoardStore, VaultUnreachableError } from './boardStore.ts'
import { HttpBoardStore } from './httpBoardStore.ts'
import type { VaultAnswer, VaultInfo } from './vaultApi.ts'

export type StoreChoice =
  | { kind: 'vault'; store: BoardStore; folder: string }
  | { kind: 'browser'; store: BoardStore }
  | { kind: 'unreachable'; store: BoardStore }

/** Stands in for the board when Yuriful could not be reached: loading fails, so the tab opens read-only and saves nothing. */
export const unreachableStore: BoardStore = {
  load: () => Promise.reject(new VaultUnreachableError()),
  save: () => Promise.reject(new VaultUnreachableError()),
  pruneAssets: async () => {},
}

const isVaultInfo = (v: unknown): v is VaultInfo => {
  if (typeof v !== 'object' || v === null) return false
  const { format, folder, device } = v as Record<string, unknown>
  return typeof format === 'number' && typeof folder === 'string' && typeof device === 'string'
}

/** A JSON answer only a vault server gives: one of its own refusals or failures (`{ ok: false, error }`). */
const isVaultRefusal = (v: unknown): boolean => typeof v === 'object' && v !== null && (v as Record<string, unknown>).ok === false && typeof (v as Record<string, unknown>).error === 'string'

export interface ChooseStoreOptions {
  fetch?: typeof globalThis.fetch
  /** The browser's own store, made only when it is the one chosen. */
  browserStore?: () => BoardStore
  vaultStore?: (info: VaultInfo & { vault?: string }) => BoardStore
}

/** The store for a vault's answer: with its key and folder when the answer has a key (rule 28a). */
const httpStoreFor = (info: VaultInfo & { vault?: string }): BoardStore =>
  new HttpBoardStore(typeof info.vault === 'string' ? { vault: { key: info.vault, folder: info.folder } } : {})

export async function chooseStore(opts: ChooseStoreOptions = {}): Promise<StoreChoice> {
  const fetchFn = opts.fetch ?? ((input, init) => globalThis.fetch(input, init))
  let res: Response
  try {
    res = await fetchFn('/api/vault', { headers: { Accept: 'application/json' }, cache: 'no-store' })
  } catch {
    return { kind: 'unreachable', store: unreachableStore }
  }
  let body: unknown = null
  if ((res.headers.get('content-type') ?? '').includes('application/json')) {
    try {
      body = await res.json()
    } catch {
      return { kind: 'unreachable', store: unreachableStore } // cut off part way: the server went away
    }
  }
  if (res.ok && isVaultInfo(body)) return { kind: 'vault', store: (opts.vaultStore ?? httpStoreFor)(body as VaultInfo & Partial<Pick<VaultAnswer, 'vault'>>), folder: body.folder }
  if (isVaultRefusal(body)) return { kind: 'unreachable', store: unreachableStore }
  return { kind: 'browser', store: (opts.browserStore ?? (() => new IndexedDbBoardStore()))() }
}
