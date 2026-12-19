/**
 * The board list's actions (agent canvas, Slice 3 plan, B23, B27 to B36; "Settled before the
 * tests of 3c-2 were written", points 4 to 9): the requests, sent as the list's own request is, and
 * the one sentence a refused action shows at the foot of the list.
 */
import { cannotWriteMessage, heldSentence } from './cannotWrite.ts'
import { STARTUP_UNREACHABLE_MESSAGE } from './hydrate.ts'
import type { ActionAnswer, ActionRequest, DirectEditsAnswer, DirectEditsRequest } from './vaultApi.ts'
import { VAULT_HEADER } from './vaultApi.ts'

export type ListAction = 'rename' | 'duplicate' | 'delete' | 'restore'

/** A refusal of a list action (a save's kinds, or `other-board`). */
export type ActionRefusal = Exclude<ActionAnswer, { ok: true }>

/**
 * What the row acted on showed: its file (for a restore, the bin entry), and the name its link or its
 * line had. A rename, duplicate or delete also has the row's board id, null for a row without one.
 */
export type Shown = { name: string } & (Sent | { file: string; action: 'direct-edits'; id: string | null; enabled: boolean })

/** The row actions sent through `sendAction`, without their display name. */
export type Sent = { file: string } & ({ action: 'restore' } | { action: Exclude<ListAction, 'restore'>; id: string | null })

/** Point 12: an answer the list does not know (a folder changed under the page, rule 28d, say). */
const NOT_DONE = 'That couldn’t be done.'

/** Point 9: why the action could not be done. `answer` null: no answer at all. `folder`: the folder's name as the header shows it. */
export function actionRefusal(answer: ActionRefusal | null, shown: Pick<Shown, 'file' | 'name' | 'action'>, folder: string): string {
  if (answer === null) return STARTUP_UNREACHABLE_MESSAGE // B15; the rows stay
  switch (answer.error) {
    case 'busy':
      return heldSentence(answer.file, 'try again')
    case 'cannot-write':
      return cannotWriteMessage(answer, folder, 'try again')
    case 'conflict':
    case 'deleted':
      return `“${shown.name}” is no longer in ${shown.action === 'restore' ? 'Deleted boards' : folder}.`
    case 'newer':
      return `${shown.file} was saved by a newer Yuriful.`
    case 'unstorable':
      // As a refused save shows it: the folder's own reason ("An image on this board is not in assets.").
      return answer.detail || NOT_DONE
    case 'other-board':
      // The row's file holds another board now (renamed away, and the name taken); the rows are loaded again.
      return `“${shown.name}” is a different board now. Nothing was changed.`
    case 'bad-request':
      return NOT_DONE
    default:
      return unknownAnswer(answer)
  }
}

/** Point 12: a refusal the types do not know (another folder, rule 28d, say). A refusal they know and the switch above does not handle fails to compile here. */
const unknownAnswer = (answer: never): string => (void answer, NOT_DONE)

const isAnswer = (v: unknown): v is ActionAnswer =>
  typeof v === 'object' && v !== null && ((v as { ok?: unknown }).ok === true ? typeof (v as { file?: unknown }).file === 'string' : typeof (v as { error?: unknown }).error === 'string')

const actionPath = (shown: Sent): string =>
  shown.action === 'restore' ? `/api/bin/${encodeURIComponent(shown.file)}/restore` : `/api/boards/${encodeURIComponent(shown.file)}/${shown.action}`

/**
 * Sends one action. Null when there is no answer at all; an answer the list does not know is taken as
 * a request that could not be done. `title` is a rename's. A rename, duplicate or delete carries the
 * row's id (`ActionRequest`); a restore carries nothing. Sent with `keepalive`, so that a rename kept
 * by following a link is not dropped as the page goes (point 13 of "Settled while the tests…").
 */
export async function sendAction(
  shown: Sent,
  vault: string | undefined,
  title?: string,
  fetchFn: typeof globalThis.fetch = (input, init) => globalThis.fetch(input, init),
): Promise<ActionAnswer | null> {
  const body: ActionRequest | null = shown.action === 'restore' ? null : { id: shown.id, ...(title !== undefined && { title }) }
  const answer = await postAction(actionPath(shown), body, vault, fetchFn)
  return answer === null || isAnswer(answer) ? answer : { ok: false, error: 'bad-request', detail: '' }
}

export async function setBoardDirectEdits(
  file: string, id: string | null, enabled: boolean, vault?: string,
  fetchFn: (path: string, init: RequestInit) => Promise<Response> = (path, init) => globalThis.fetch(path, init),
): Promise<DirectEditsAnswer | null> {
  const answer = await postAction(`/api/boards/${encodeURIComponent(file)}/direct-edits`, { id, enabled }, vault, fetchFn)
  if (answer === null || (isAnswer(answer) && !answer.ok)) return answer
  if (typeof answer === 'object' && 'ok' in answer && answer.ok === true && 'directEdits' in answer && typeof answer.directEdits === 'boolean') {
    return { ok: true, directEdits: answer.directEdits }
  }
  return { ok: false, error: 'bad-request', detail: '' }
}

async function postAction(path: string, body: ActionRequest | DirectEditsRequest | null, vault: string | undefined, fetchFn: (path: string, init: RequestInit) => Promise<Response>): Promise<unknown> {
  try {
    const res = await fetchFn(path, {
      method: 'POST',
      keepalive: true,
      cache: 'no-store',
      headers: { Accept: 'application/json', ...(body !== null && { 'Content-Type': 'application/json' }), ...(typeof vault === 'string' && { [VAULT_HEADER]: vault }) },
      ...(body !== null && { body: JSON.stringify(body) }),
    })
    return await res.json()
  } catch {
    return null
  }
}
