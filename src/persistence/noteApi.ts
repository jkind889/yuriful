/**
 * The tab's side of the note routes (Slice 5 plan, N13, T1 and T5 to T10): typed calls to
 * `/api/notes…`, made through the board store's own request, so each carries the folder's key
 * (`X-Yuriful-Vault`) and the token cookie as every board request does. Only a board kept in a folder
 * has one; the browser's own storage never asks for a note.
 */
import type { NoteDeleteAnswer, NoteListAnswer, NoteReadAnswer, NoteRenameAnswer, NoteRestoreAnswer, NoteWriteAnswer } from './vaultApi.ts'

export interface NoteApi {
  /** `GET /api/notes`: every note and this computer's recently deleted ones. */
  list(): Promise<NoteListAnswer>
  /** `GET /api/notes/<path>`: a note's Markdown and revision. */
  read(path: string): Promise<NoteReadAnswer>
  /** `POST /api/notes`: a new note named `name` (a path under `notes/`, with or without `.md`); `unique` takes the next free name. */
  create(name: string, content: string, unique: boolean): Promise<NoteWriteAnswer>
  /** `PUT /api/notes/<path>`: a note saved over the revision it was edited from. */
  save(path: string, content: string, baseRevision: string): Promise<NoteWriteAnswer>
  /** `POST /api/notes/rename`: the note and every card of it on every board follow (T9). */
  rename(from: string, to: string): Promise<NoteRenameAnswer>
  /** `POST /api/notes/delete`: into the bin (T7); see `NoteDeleteAnswer` for `onlyIfUnreferenced`. */
  remove(path: string, opts?: { onlyIfUnreferenced?: boolean; ignoreBoard?: string }): Promise<NoteDeleteAnswer>
  /** `POST /api/notes/restore`: out of the bin (T10). */
  restore(binId: string): Promise<NoteRestoreAnswer>
}

/** A note's path as the segments of an address, each encoded on its own. */
export const notePathUrl = (path: string): string => `/api/notes/${path.split('/').map(encodeURIComponent).join('/')}`

/** Thrown when the server answered something that is not a note answer (it is not Yuriful, or it failed). */
export class NoteRequestError extends Error {
  constructor(status: number) {
    super(`Yuriful could not answer (${status}).`)
    this.name = 'NoteRequestError'
  }
}

/**
 * The note calls over `request`, which throws `VaultUnreachableError` when Yuriful cannot be reached
 * (the board store's own). An answer in JSON is given whatever its status: a refusal is an answer.
 */
export function createNoteApi(request: (path: string, init?: RequestInit) => Promise<Response>): NoteApi {
  const call = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const res = await request(path, init)
    const answer: unknown = await res.json().catch(() => null)
    if (typeof answer !== 'object' || answer === null || typeof (answer as { ok?: unknown }).ok !== 'boolean') throw new NoteRequestError(res.status)
    return answer as T
  }
  const post = <T>(path: string, body: unknown, method = 'POST') => call<T>(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return {
    list: () => call<NoteListAnswer>('/api/notes'),
    read: (path) => call<NoteReadAnswer>(notePathUrl(path)),
    create: (name, content, unique) => post<NoteWriteAnswer>('/api/notes', { name, content, ...(unique && { unique: true }) }),
    save: (path, content, baseRevision) => post<NoteWriteAnswer>(notePathUrl(path), { content, baseRevision }, 'PUT'),
    rename: (from, to) => post<NoteRenameAnswer>('/api/notes/rename', { from, to }),
    remove: (path, opts = {}) => post<NoteDeleteAnswer>('/api/notes/delete', { path, ...(opts.onlyIfUnreferenced && { onlyIfUnreferenced: true }), ...(opts.ignoreBoard !== undefined && { ignoreBoard: opts.ignoreBoard }) }),
    restore: (binId) => post<NoteRestoreAnswer>('/api/notes/restore', { binId }),
  }
}
