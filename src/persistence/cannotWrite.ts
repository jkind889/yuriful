/**
 * The words for a folder Yuriful cannot write to (agent canvas, Slice 2 plan, step 2g, rules W4,
 * W6 and W7 and "Words on screen"). Every sentence is built from one reason: the tab's "Couldn’t
 * save" sentence, the reason in a failed copy, and the line the command prints. No browser-only
 * API and nothing of Node: the tab and the command both use it.
 */
import type { CannotWriteReason } from './vaultApi.ts'

/** What stopped a write: `place` is the folder that could not be written, `code` the system's code. */
export interface CannotWrite {
  reason: CannotWriteReason
  place: string
  code: string
}

/** What to do next: the tab's Retry button, a reload, or, on the board list, which has no Retry, trying again. */
export type ThenWhat = 'Retry' | 'Reload' | 'try again'

const permissionHint = (then: ThenWhat) => `Check the folder’s permissions, then ${then}.`
const fullHint = (then: ThenWhat) => `Free some space, then ${then}.`
const PERMISSION_HINT = permissionHint('Retry')
const FULL_HINT = fullHint('Retry')

/** Rule 17: a file another program holds, and what to do once it lets go. */
export function heldSentence(file: string, then: ThenWhat): string {
  return `${file} is open in another program. Close it there, then ${then}.`
}

/** The reason as a failed copy gives it (rule W6): "Yuriful isn’t allowed to write to Second/boards". `folder` names the disk that is full. */
export function cannotWriteReason(answer: CannotWrite, folder: string): string {
  switch (answer.reason) {
    case 'permission':
      return `Yuriful isn’t allowed to write to ${answer.place}`
    case 'full':
      return `the disk holding ${folder} is full`
    case 'other':
      return `Yuriful couldn’t write to ${answer.place} (${answer.code})`
  }
}

/** The reason as a sentence of its own: the line the command prints (rule W7), with the folder's whole path as `place` and `folder`. */
export function cannotWriteSentence(answer: CannotWrite, folder: string): string {
  const reason = cannotWriteReason(answer, folder)
  return `${reason.charAt(0).toUpperCase()}${reason.slice(1)}.`
}

/** What the header says under "Couldn’t save" (rule W4): the sentence, and what to do before Retry (on the board list, which has no Retry, before trying again). */
export function cannotWriteMessage(answer: CannotWrite, folder: string, then: ThenWhat = 'Retry'): string {
  const sentence = cannotWriteSentence(answer, folder)
  switch (answer.reason) {
    case 'permission':
      return `${sentence} ${permissionHint(then)}`
    case 'full':
      return `${sentence} ${fullHint(then)}`
    case 'other':
      return sentence
  }
}

/** The reason inside a sentence of `cannotWriteMessage`, as a failed copy gives it (rule W6), or null when the message is not one. */
export function reasonInCannotWriteMessage(message: string): string | null {
  const permission = /^(Yuriful isn’t allowed to write to .+)\. (.+)$/.exec(message)
  if (permission?.[2] === PERMISSION_HINT) return permission[1]!
  const full = /^The (disk holding .+ is full)\. (.+)$/.exec(message)
  if (full?.[2] === FULL_HINT) return `the ${full[1]!}`
  const other = /^(Yuriful couldn’t write to .+ \(E[A-Z0-9]+\))\.$/.exec(message)
  return other ? other[1]! : null
}
