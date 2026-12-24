/**
 * The tab's side of the proposal routes (Slice 7 plan, A28, T22, T30, T33 to T35, T39, T44): typed calls
 * to `/api/boards/<file>/proposals…` and to the image files those proposals add, made through the board
 * store's own request as the note calls are (`noteApi.ts`), so each carries the folder's key and the token
 * cookie. Only a board kept in a folder has one; the browser's own storage never asks for a proposal (T29).
 */
import type { ListedProposal } from '../model/proposals/index.ts'
import { isVideoMime, type StoredAsset } from '../model/types.ts'
import { imageNameOfFile, imageTypeOfFileName } from '../model/vaultNames.ts'
import type { ProposalListAnswer, ProposalOutcomeEntry, ProposalOutcomesAnswer } from './vaultApi.ts'

export type { ProposalListAnswer, ProposalOutcomeEntry, ProposalOutcomesAnswer } from './vaultApi.ts'

export interface ProposalsApi {
  /** `GET /api/boards/<file>/proposals`: the board's proposals, oldest first, and where their images are (T39). */
  list(boardFile: string, state?: 'pending' | 'all'): Promise<ProposalListAnswer>
  /** One proposal as the folder has it now, decided and replaced ones included; null when the board has none of that id, undefined when Yuriful could not say. */
  find?(boardFile: string, id: string): Promise<ListedProposal | null | undefined>
  /** `POST /api/boards/<file>/proposals/<id>/outcomes`: the tab's decisions, all or nothing. */
  decide(boardFile: string, id: string, outcomes: readonly ProposalOutcomeEntry[]): Promise<ProposalOutcomesAnswer>
  /** `GET /api/assets/<file>`: a proposed image's bytes, kept under its id (T39); null when the file is gone. */
  image(id: string, file: string): Promise<StoredAsset | null>
  /** Verify the original without downloading it. The player streams it only when needed. */
  video(id: string, file: string): Promise<StoredAsset | null>
  /** Check whether an asset file still exists on disk without downloading its bytes. */
  exists?(file: string): Promise<boolean>
}

/** Thrown when the server answered something that is not a proposal answer (it is not Yuriful, or it failed). */
export class ProposalRequestError extends Error {
  constructor(status: number) {
    super(`Yuriful could not answer (${status}).`)
    this.name = 'ProposalRequestError'
  }
}

const boardPath = (file: string) => `/api/boards/${encodeURIComponent(file)}/proposals`

export function proposalPreviewUrl(boardFile: string, proposalId: string, view: 'overview' | 'close', boardId?: string): string {
  const query = boardId ? `?id=${encodeURIComponent(boardId)}` : ''
  return `${boardPath(boardFile)}/${encodeURIComponent(proposalId)}/preview/${view}${query}`
}

/**
 * The proposal calls over `request`, which throws `VaultUnreachableError` when Yuriful cannot be reached (the
 * board store's own). An answer in JSON is given whatever its status: a refusal is an answer. `held` is told
 * the id of every image fetched and video verified, so the store knows that file is already in `assets/` and
 * never uploads it a second time (T39).
 */
export function createProposalsApi(request: (path: string, init?: RequestInit) => Promise<Response>, opts: { held?(id: string): void } = {}): ProposalsApi {
  const call = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const res = await request(path, init)
    const answer: unknown = await res.json().catch(() => null)
    if (typeof answer !== 'object' || answer === null || Array.isArray(answer) || typeof (answer as { ok?: unknown }).ok !== 'boolean') throw new ProposalRequestError(res.status)
    return answer as T
  }
  const list: ProposalsApi['list'] = (boardFile, state) => call<ProposalListAnswer>(`${boardPath(boardFile)}${state === undefined ? '' : `?state=${state}`}`)
  return {
    list,
    find: async (boardFile, id) => {
      const all = await list(boardFile, 'all')
      return all.ok ? all.proposals.find((p) => p.id === id) ?? null : undefined
    },
    decide: (boardFile, id, outcomes) =>
      call<ProposalOutcomesAnswer>(`${boardPath(boardFile)}/${encodeURIComponent(id)}/outcomes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ outcomes }),
      }),
    image: async (id, file) => {
      const res = await request(`/api/assets/${encodeURIComponent(file)}`)
      if (res.status === 404) return null
      if (!res.ok) throw new ProposalRequestError(res.status)
      const asset: StoredAsset = { id, name: imageNameOfFile(file), type: imageTypeOfFileName(file), bytes: await res.arrayBuffer() }
      opts.held?.(id)
      return asset
    },
    video: async (id, file) => {
      const path = `/api/assets/${encodeURIComponent(file)}`
      const res = await request(path, { method: 'HEAD' })
      if (res.status === 404) return null
      if (!res.ok) throw new ProposalRequestError(res.status)
      const type = imageTypeOfFileName(file)
      if (!isVideoMime(type) || !isVideoMime(res.headers.get('Content-Type') ?? type)) return null
      opts.held?.(id)
      return { id, name: imageNameOfFile(file), type, bytes: new ArrayBuffer(0), url: res.url || path }
    },
    exists: async (file) => {
      const res = await request(`/api/assets/${encodeURIComponent(file)}`, { method: 'HEAD' })
      if (res.status === 404) return false
      if (!res.ok) throw new ProposalRequestError(res.status)
      return true
    },
  }
}
