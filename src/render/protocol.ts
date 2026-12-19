import type { BoardDoc } from '../model/types.ts'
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

export type RenderDraftResult =
  | {
      ok: true
      dataBase64: string
      mimeType: 'image/png'
      width: number
      height: number
      boxes: MeasuredBox[]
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

export interface YurifulPreviewBridge {
  renderDraft(request: RenderDraftRequest): Promise<RenderDraftResult>
  renderTarget(request: RenderTargetRequest): Promise<RenderTargetResult>
}

declare global {
  interface Window {
    __yurifulPreview?: YurifulPreviewBridge
  }
}
