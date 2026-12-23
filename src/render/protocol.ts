import type { Proposal } from '../model/proposals/types.ts'
import type { BoardDoc, TextRecord } from '../model/types.ts'
import type { LiveLegendEntry } from '../persistence/vaultApi.ts'

/**
 * Shared request/response contract between the server's hidden preview browser
 * (`server/previewBrowser.ts`) and the app's headless render page (`render.html` /
 * `src/render/previewEntry.ts`). Pure types only.
 */

export interface PreviewAssetPayload {
  id: string
  mimeType: string
  dataBase64: string
}

export interface PreviewFontPayload {
  id: string
  dataBase64: string
}

/** Scene-space measured geometry returned alongside a rendered draft for future checks. */
export interface MeasuredBox {
  id: string
  code?: string
  kind: 'frame' | 'image' | 'text' | 'video'
  left: number
  top: number
  right: number
  bottom: number
  frameId?: string
  drawnHeight?: number
}

export interface RenderDraftRequest {
  doc: BoardDoc
  assets: PreviewAssetPayload[]
  fonts: PreviewFontPayload[]
  /** Maximum width/height in pixels (default 1600). */
  maxSide?: number
}

/** Objective faults (blocking) and warnings (non-blocking) measured in Chromium. */
export interface PreviewCheckResult {
  refusals: string[]
  warnings: string[]
}

export type RenderDraftResult =
  | {
      ok: true
      dataBase64: string
      mimeType: 'image/png'
      width: number
      height: number
      boxes: MeasuredBox[]
      checks?: PreviewCheckResult
    }
  | { ok: false; error: string }

export interface RenderTargetRequest {
  doc: BoardDoc
  /** Frame (id, anchor, code, name), comma-separated item ids/codes, or `'board'` for whole board. */
  target: string
  labels: boolean
  width: number
  /** Asset id -> relative URL on the running vault (e.g. `/api/assets/<file>`). */
  assetUrls: Record<string, string>
  /** Imported vault font ids referenced by the board (fetched from `/api/fonts/<id>`). */
  fontIds: string[]
}

export type RenderTargetResult =
  | {
      ok: true
      dataBase64: string
      mimeType: 'image/webp'
      width: number
      height: number
      legend: LiveLegendEntry[]
    }
  | { ok: false; error: string }

export interface PreviewImageResult {
  dataBase64: string
  mimeType: 'image/png'
  width: number
  height: number
}

/** One numbered change to highlight on a proposal preview (1-based `n`). */
export interface ProposalHighlight {
  n: number
  /** Frame or object ids in `doc` added, moved, resized, edited or restyled by change `n`. */
  ids: string[]
  /** Optional scene-space fallback boxes (e.g. where a removed item stood or wire endpoints). */
  rects?: Array<{ left: number; top: number; right: number; bottom: number }>
}

export interface RenderProposalRequest {
  /** Board document as it stands now (look-first) or after applying the proposed changes in memory. */
  doc: BoardDoc
  /** In-memory image bytes for `add-image` changes (never written to `assets/`). */
  assets: PreviewAssetPayload[]
  /** Existing vault asset id -> relative URL (`/api/assets/<file>`). */
  assetUrls: Record<string, string>
  /** Imported vault font ids referenced by existing or added cards. */
  fontIds: string[]
  /** Empty for the look-first overview; non-empty to outline the changed area, number changes and return a close view. */
  highlights: ProposalHighlight[]
  /** When given, Chromium measures existing cards first, resolves the proposal in real layout and derives highlights. */
  proposal?: Proposal
  /** The other proposals that wait on this board. `proposal` is placed clear of what they would add. They are not drawn. */
  waiting?: Proposal[]
  /** Linked note Markdown contents (`noteFile -> text`) needed when `proposal` or one of `waiting` adds linked note cards. */
  noteWords?: Record<string, string>
  /** Maximum width/height in pixels for each returned picture (default 1600). */
  maxSide?: number
}

/** Real-DOM text measurements captured during a Chromium proposal preview for direct-edit parity. */
export interface MeasuredLayout {
  before: Record<string, { width: number; height: number }>
  byKey: Record<string, { width: number; height: number }>
}

/** Stable key matching a text card's measurable layout properties across preview and direct-apply. */
export function textMeasureKey(rec: Pick<
  TextRecord,
  'text' | 'blocks' | 'spans' | 'headings' | 'width' | 'fontSize' | 'font' | 'align' | 'minHeight' | 'height' | 'surface' | 'captionBackground'
> & { inLayout?: boolean }): string {
  return JSON.stringify([
    rec.text, rec.blocks ?? null, rec.spans ?? null, rec.headings ?? null,
    rec.width, rec.fontSize, rec.font ?? null, rec.align ?? null,
    rec.minHeight ?? null, rec.height ?? null, rec.surface ?? null,
    rec.captionBackground ?? null, rec.inLayout === true,
  ])
}

export type RenderProposalResult =
  | {
      ok: true
      overview: PreviewImageResult
      close?: PreviewImageResult
      boxes: MeasuredBox[]
      measuredLayout?: MeasuredLayout
      checks?: PreviewCheckResult
    }
  | { ok: false; error: string; refusals?: string[] }

export interface ExtractVideoRequest {
  /** Authenticated relative URL on the running vault (e.g. `/api/stash/video/<id>` or `/api/preview/video/<id>`). */
  url: string
  /** Display or stem filename for generated stills. */
  name: string
}

export type ExtractVideoResult =
  | {
      ok: true
      sourceWidth: number
      sourceHeight: number
      durationSec?: number
      posterTimeSec: number
      poster: { mimeType: string; dataBase64: string }
      keyframes: Array<{ mimeType: string; dataBase64: string }>
    }
  | { ok: false; error: string }

export interface YurifulPreviewBridge {
  renderDraft(request: RenderDraftRequest): Promise<RenderDraftResult>
  renderTarget(request: RenderTargetRequest): Promise<RenderTargetResult>
  renderProposal(request: RenderProposalRequest): Promise<RenderProposalResult>
  extractVideo(request: ExtractVideoRequest): Promise<ExtractVideoResult>
}

declare global {
  interface Window {
    __yurifulPreview?: YurifulPreviewBridge
  }
}
