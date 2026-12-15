/**
 * Asking the folder what holds some words (agent canvas Slice 4, step 4e, point 1): `GET /api/find`,
 * sent with the folder's key (rule 28c) so that a tab left open on another folder is not answered.
 */
import type { FindAnswer } from './vaultApi.ts'
import { VAULT_HEADER } from './vaultApi.ts'

/**
 * What the folder found for `words`, or null when there was no answer (Yuriful stopped, a refusal, an
 * answer that cannot be read). A request cancelled through `signal` also gives null.
 */
export async function findInBoards(words: string, vault: string | undefined, signal?: AbortSignal, fetchFn: typeof globalThis.fetch = (input, init) => globalThis.fetch(input, init)): Promise<FindAnswer | null> {
  try {
    const res = await fetchFn(`/api/find?q=${encodeURIComponent(words)}`, {
      headers: { Accept: 'application/json', ...(typeof vault === 'string' && { [VAULT_HEADER]: vault }) },
      cache: 'no-store',
      signal,
    })
    if (!res.ok) return null
    const body = (await res.json()) as Partial<FindAnswer> | null
    if (body?.ok !== true || !Array.isArray(body.hits) || !Array.isArray(body.notSearched)) return null
    return { ok: true, hits: body.hits, more: body.more === true, notSearched: body.notSearched }
  } catch {
    return null
  }
}
