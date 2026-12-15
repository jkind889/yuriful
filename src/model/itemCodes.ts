/**
 * Short label codes (agent canvas Slice 6, step 6a: docs/agent-canvas-slice-6-plan.md, rules L1 to
 * L4; spec rule 32 and V2). Pure: no browser and no Node.
 *
 * Every frame, image and text of a saved board carries `code`, two or three characters unique on the
 * board, so that a picture can label an item and a person can say "move K4 beside B2". The stored id
 * stays the item's identity. Codes are given when the tab saves (`withItemCodes`, beside `withSizes`),
 * and an item keeps its code for good.
 */
import { CODE_ALPHABET, isValidItemCode } from './codeAlphabet.ts'
import { sameBoard } from './sizes.ts'
import type { BoardDoc, FrameRecord, ObjectRecord } from './types.ts'

export { CODE_ALPHABET, isValidItemCode }

/** L1: codes are two characters while fewer than this many are in use on the board, three from then on. */
export const TWO_CHARACTER_LIMIT = 600

/** The code `n` of all codes of this length, counted in alphabet order. */
function nthCode(n: number, length: number): string {
  let out = ''
  for (let i = 0; i < length; i++) {
    out = CODE_ALPHABET[n % CODE_ALPHABET.length]! + out
    n = Math.floor(n / CODE_ALPHABET.length)
  }
  return out
}

/**
 * L1: a code not in `used`, of two characters while fewer than 600 are in use and three from then
 * on, picked at random. Null only when every code of that length is taken (15,625 three-character
 * codes: a board this build never holds).
 */
export function generateItemCode(used: ReadonlySet<string>, random: () => number = Math.random): string | null {
  const length = used.size < TWO_CHARACTER_LIMIT ? 2 : 3
  const total = CODE_ALPHABET.length ** length
  const index = (r: number) => Math.min(total - 1, Math.max(0, Math.floor(r * total)))
  for (let tries = 0; tries < 32; tries++) {
    const code = nthCode(index(random()), length)
    if (!used.has(code)) return code
  }
  // A full board, or a generator that keeps answering the same: walk on from a random start.
  const start = index(random())
  for (let k = 0; k < total; k++) {
    const code = nthCode((start + k) % total, length)
    if (!used.has(code)) return code
  }
  return null
}

type Coded = FrameRecord | ObjectRecord

/** `rec` with exactly this code (none when undefined), or `rec` itself when it already has it. */
function withCode<T extends Coded>(rec: T, code: string | undefined): T {
  if (rec.code === code && (code !== undefined || !('code' in rec))) return rec
  const out = { ...rec }
  if (code === undefined) delete out.code
  else out.code = code
  return out
}

/** `list` with each record given `codeOf(record)`, or `list` itself when nothing changes. */
function mapCodes<T extends Coded>(list: T[], codeOf: (rec: T) => string | undefined): T[] {
  let out: T[] | null = null
  list.forEach((rec, i) => {
    const next = withCode(rec, codeOf(rec))
    if (next !== rec) (out ??= list.slice())[i] = next
  })
  return out ?? list
}

/** L3: frames and items without any code: what a copy starts from. The same object when none has one. */
export function stripItemCodes<T extends Pick<BoardDoc, 'frames' | 'objects'>>(board: T): T {
  const frames = mapCodes(board.frames, () => undefined)
  const objects = mapCodes(board.objects, () => undefined)
  return frames === board.frames && objects === board.objects ? board : { ...board, frames, objects }
}

/** Each frame and item whose id `codes` names, given that code (others are left as they are). The same object when nothing changes. */
export function stampItemCodes<T extends Pick<BoardDoc, 'frames' | 'objects'>>(board: T, codes: ReadonlyMap<string, string>): T {
  const codeOf = (rec: Coded) => codes.get(rec.id) ?? rec.code
  const frames = mapCodes(board.frames, codeOf)
  const objects = mapCodes(board.objects, codeOf)
  return frames === board.frames && objects === board.objects ? board : { ...board, frames, objects }
}

/**
 * L3: the board a save stores: `next` (the board about to be saved) with a code on every frame and
 * item, against `saved` (the board as last saved, null when nothing is). Mirrors `withSizes`, and
 * runs beside it. Never throws.
 *
 *  - A record keeps its own valid code, or else the one it was saved with. Where two records claim
 *    one code, the record that held it when last saved keeps it, then the first in board order
 *    (frames, then items); the other loses it.
 *  - A save that carries no change of yours (only the view, sizes or codes differ from `saved`)
 *    gives no new code; otherwise every frame and item still without one gets a fresh one, unique
 *    on the board.
 *  - `next` itself, the same object, when nothing is to change.
 */
export function withItemCodes(saved: BoardDoc | null, next: BoardDoc, random: () => number = Math.random): BoardDoc {
  const savedCode = new Map<string, string>()
  for (const rec of saved ? [...saved.frames, ...saved.objects] : []) if (isValidItemCode(rec.code)) savedCode.set(rec.id, rec.code)
  const quiet = saved !== null && sameBoard(saved, next)
  const records: Coded[] = [...next.frames, ...next.objects]
  const candidate = (rec: Coded) => (isValidItemCode(rec.code) ? rec.code : savedCode.get(rec.id))

  const used = new Set<string>()
  const given = new Map<Coded, string>()
  // The holders of a code as last saved claim first, then everything else, each in board order.
  for (const keeps of [true, false]) {
    for (const rec of records) {
      const code = candidate(rec)
      if (code === undefined || given.has(rec) || used.has(code) || (code === savedCode.get(rec.id)) !== keeps) continue
      used.add(code)
      given.set(rec, code)
    }
  }
  if (!quiet) {
    for (const rec of records) {
      if (given.has(rec)) continue
      const code = generateItemCode(used, random)
      if (code === null) continue
      used.add(code)
      given.set(rec, code)
    }
  }
  const codeOf = (rec: Coded) => given.get(rec)
  const frames = mapCodes(next.frames, codeOf)
  const objects = mapCodes(next.objects, codeOf)
  return frames === next.frames && objects === next.objects ? next : { ...next, frames, objects }
}
