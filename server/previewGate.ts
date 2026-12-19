import { createHash } from 'node:crypto'

export const PASS_TTL_MS = 30 * 60_000

/** Preserve list order and JSON's usual treatment of omitted properties. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_, v: unknown) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v
    return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
  })
}

export const sha256Hex = (input: string | Buffer): string => createHash('sha256').update(input).digest('hex')

export function proposalChangesFingerprint(changes: readonly unknown[], imageHashes: ReadonlyMap<string, string>): string {
  return sha256Hex(canonicalJson(changes.map(change => {
    if (!change || typeof change !== 'object' || !('kind' in change) || change.kind !== 'add-image' ||
        !('file' in change) || typeof change.file !== 'string') return change
    const hash = imageHashes.get(change.file)
    if (!hash) throw Error('Missing picture bytes for the proposal.')
    return { ...change, file: 'sha256:' + hash }
  })))
}

export function boardDraftFingerprint(outline: string, style: unknown, imageHashes: ReadonlyMap<string, string>): string {
  const images = [...imageHashes].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  return sha256Hex(canonicalJson({ outline, style: style ?? null, images }))
}

export const noProposalPass = {
  ok: false, error: 'no-pass', detail: 'Preview these exact changes on the current board with preview_proposal before submitting them.',
} as const
export const noBoardPass = {
  ok: false, error: 'no-pass', detail: 'Preview this exact outline and style with preview_board before creating the board.',
} as const

export type PreviewGate = ReturnType<typeof createPreviewGate>

/** One instance per running vault. No draft content or picture bytes survive a render here. */
export function createPreviewGate({ ttlMs = PASS_TTL_MS, now = Date.now } = {}) {
  const entries = new Map<string, number>()
  function current() {
    const time = now()
    for (const [key, until] of entries) if (until <= time) entries.delete(key)
    return time
  }
  function record(...parts: string[]) {
    entries.set(JSON.stringify(parts), current() + ttlMs)
  }
  function check(consume: boolean, ...parts: string[]) {
    current()
    const key = JSON.stringify(parts)
    return consume ? entries.delete(key) : entries.has(key)
  }
  type Look = [agent: string, boardId: string, rev: string]
  type Changes = [...Look, fingerprint: string]
  type Creation = [agent: string, fingerprint: string]
  return {
    recordLook: (...key: Look) => record('look', ...key),
    hasLooked: (...key: Look) => check(false, 'look', ...key),
    grantProposalPass: (...key: Changes) => record('proposal', ...key),
    hasProposalPass: (...key: Changes) => check(false, 'proposal', ...key),
    consumeProposalPass: (...key: Changes) => check(true, 'proposal', ...key),
    grantBoardPass: (...key: Creation) => record('board', ...key),
    hasBoardPass: (...key: Creation) => check(false, 'board', ...key),
    consumeBoardPass: (...key: Creation) => check(true, 'board', ...key),
  }
}
