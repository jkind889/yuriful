import { createHash } from 'node:crypto'
import { imageFileName, imageNameOfFile } from '../src/model/vaultNames.ts'
import type { MeasuredLayout } from '../src/render/protocol.ts'

export const PASS_TTL_MS = 30 * 60_000

/** Preserve list order and JSON's usual treatment of omitted properties. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_, v: unknown) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v
    return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
  })
}

export const sha256Hex = (input: string | Buffer): string => createHash('sha256').update(input).digest('hex')

/** Canonical name an uploaded picture gets in `assets/` (stripped of its id), so a rename invalidates its pass. */
export function canonicalImageName(name: string, mimeType: string): string {
  return imageNameOfFile(imageFileName({ id: '0', name, type: mimeType }))
}

/** Combine a picture's content hash and its stored name for proposal pass matching. */
export function proposalImageHash(bytes: Buffer, storedName: string): string {
  return `${sha256Hex(bytes)}:${storedName}`
}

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
  const entries = new Map<string, { until: number; boardId?: string; layout?: MeasuredLayout }>()
  const versions = new Map<string, number>()
  function current() {
    const time = now()
    for (const [key, entry] of entries) if (entry.until <= time) entries.delete(key)
    return time
  }
  function record(boardId: string | undefined, layout: MeasuredLayout | undefined, ...parts: string[]) {
    entries.set(JSON.stringify(parts), { until: current() + ttlMs, boardId, layout })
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
    recordLook: (...key: Look) => record(key[1], undefined, 'look', ...key),
    hasLooked: (...key: Look) => check(false, 'look', ...key),
    grantProposalPass: (agent: string, boardId: string, rev: string, fingerprint: string, layout?: MeasuredLayout) =>
      record(boardId, layout, 'proposal', agent, boardId, rev, fingerprint),
    hasProposalPass: (...key: Changes) => check(false, 'proposal', ...key),
    proposalPassLayout: (...key: Changes): MeasuredLayout | undefined => {
      current()
      return entries.get(JSON.stringify(['proposal', ...key]))?.layout
    },
    consumeProposalPass: (...key: Changes) => check(true, 'proposal', ...key),
    grantBoardPass: (...key: Creation) => record(undefined, undefined, 'board', ...key),
    hasBoardPass: (...key: Creation) => check(false, 'board', ...key),
    consumeBoardPass: (...key: Creation) => check(true, 'board', ...key),
    boardVersion: (boardId: string) => versions.get(boardId) ?? 0,
    invalidateBoard(boardId: string) {
      versions.set(boardId, (versions.get(boardId) ?? 0) + 1)
      for (const [key, entry] of entries) if (entry.boardId === boardId) entries.delete(key)
    },
  }
}
