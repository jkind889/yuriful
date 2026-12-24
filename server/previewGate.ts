import { createHash } from 'node:crypto'
import { placementRows } from '../src/model/proposals/index.ts'
import type { Proposal, ProposalItem } from '../src/model/proposals/index.ts'
import { imageFileName, imageNameOfFile } from '../src/model/vaultNames.ts'
import type { CachedVideoExtraction } from './previewVideos.ts'
import type { MeasuredLayout, RenderProposalResult } from '../src/render/protocol.ts'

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

/** What a draft says besides its changes. `rows`: the waiting rows it takes over, as they are stored. */
export interface DraftTies {
  supersedes?: readonly string[]
  request?: string
  rows?: readonly ProposalItem[]
}

export function proposalChangesFingerprint(changes: readonly unknown[], mediaHashes: ReadonlyMap<string, string>, ties: DraftTies = {}): string {
  const exact = changes.map(change => {
    if (!change || typeof change !== 'object' || !('kind' in change) || (change.kind !== 'add-image' && change.kind !== 'add-video') ||
        !('file' in change) || typeof change.file !== 'string') return change
    const hash = mediaHashes.get(change.file)
    if (!hash) throw Error('Missing media bytes for the proposal.')
    return { ...change, file: 'sha256:' + hash }
  })
  const { supersedes, request, rows = [] } = ties
  if (!supersedes && request === undefined) return sha256Hex(canonicalJson(exact))
  return sha256Hex(canonicalJson({ changes: exact, supersedes: supersedes && [...supersedes].sort(), request, rows }))
}

/** Of the room other waiting proposals take, as a preview was placed around it. A decision, a new proposal or a combined one changes it. */
export function reservationOf(others: readonly Proposal[]): string {
  return sha256Hex(canonicalJson(others.map(p => ({ id: p.id, rows: placementRows(p) })).filter(p => p.rows.length)))
}

const PLACED = new Set(['add-text', 'add-image', 'add-video', 'add-frame', 'reuse', 'move'])
/** Whether any of a draft's changes is placed clear of what else waits. */
export const placesSomething = (changes: readonly unknown[]): boolean =>
  changes.some(c => !!c && typeof c === 'object' && 'kind' in c && PLACED.has(String(c.kind)))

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

export const waitingChanged = {
  ok: false, error: 'waiting-changed', detail: 'Another proposal on this board arrived or was decided after your preview, so your changes could land in its space. Preview them again.',
} as const

export interface PassArtifacts {
  /** `reservationOf` what else waited when the preview was placed. */
  reservation?: string
  /** When the checks refused none of these changes. */
  checkedAt?: number
  /** Keyed by content and stored name. Each Mac attachment gets a fresh handle on submit. */
  extractedVideos?: Map<string, CachedVideoExtraction>
  layout?: MeasuredLayout
  warnings?: string[]
  overviewPng?: Buffer
  closePng?: Buffer
}

export function passArtifacts(result: Extract<RenderProposalResult, { ok: true }>): PassArtifacts {
  return {
    layout: result.measuredLayout,
    warnings: result.checks?.warnings,
    ...(result.checks && !result.checks.refusals.length && { checkedAt: Date.now() }),
    overviewPng: Buffer.from(result.overview.dataBase64, 'base64'),
    ...(result.close && { closePng: Buffer.from(result.close.dataBase64, 'base64') }),
  }
}

/** One instance per running vault. Release rendered pictures even if no further requests arrive. */
export function createPreviewGate({ ttlMs = PASS_TTL_MS, now = Date.now } = {}) {
  const entries = new Map<string, { until: number; boardId?: string; artifacts?: PassArtifacts; timer?: NodeJS.Timeout }>()
  const versions = new Map<string, number>()
  function forget(key: string) {
    clearTimeout(entries.get(key)?.timer)
    return entries.delete(key)
  }
  function current() {
    const time = now()
    for (const [key, entry] of entries) if (entry.until <= time) forget(key)
    return time
  }
  function record(boardId: string | undefined, artifacts: PassArtifacts | undefined, ...parts: string[]) {
    const key = JSON.stringify(parts)
    forget(key)
    const until = current() + ttlMs
    const timer = artifacts && setTimeout(() => entries.delete(key), ttlMs).unref()
    entries.set(key, { until, boardId, artifacts, timer })
  }
  function check(consume: boolean, ...parts: string[]) {
    current()
    const key = JSON.stringify(parts)
    return consume ? forget(key) : entries.has(key)
  }
  type Look = [agent: string, boardId: string, rev: string]
  /** `passId` names the one submission a pass is for. Without it, any submission of the same changes by the agent can use the pass. */
  type Changes = [...Look, fingerprint: string, passId?: string]
  const proposalKey = ([agent, boardId, rev, fingerprint, passId = '']: Changes) => ['proposal', agent, boardId, rev, fingerprint, passId]
  type Creation = [agent: string, fingerprint: string]
  return {
    recordLook: (...key: Look) => record(key[1], undefined, 'look', ...key),
    hasLooked: (...key: Look) => check(false, 'look', ...key),
    grantProposalPass: (agent: string, boardId: string, rev: string, fingerprint: string, artifacts?: PassArtifacts, passId?: string) =>
      record(boardId, artifacts, ...proposalKey([agent, boardId, rev, fingerprint, passId])),
    hasProposalPass: (...key: Changes) => check(false, ...proposalKey(key)),
    proposalPassArtifacts: (...key: Changes): PassArtifacts | undefined => {
      current()
      return entries.get(JSON.stringify(proposalKey(key)))?.artifacts
    },
    consumeProposalPass: (...key: Changes) => check(true, ...proposalKey(key)),
    grantBoardPass: (...key: Creation) => record(undefined, undefined, 'board', ...key),
    hasBoardPass: (...key: Creation) => check(false, 'board', ...key),
    consumeBoardPass: (...key: Creation) => check(true, 'board', ...key),
    boardVersion: (boardId: string) => versions.get(boardId) ?? 0,
    invalidateBoard(boardId: string) {
      versions.set(boardId, (versions.get(boardId) ?? 0) + 1)
      for (const [key, entry] of entries) if (entry.boardId === boardId) forget(key)
    },
  }
}
