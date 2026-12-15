import type { Editor, ProposalVersion } from '../editor/Editor.ts'
import { versionPicture, type VersionAssets } from '../editor/versionPicture.ts'
import type { BoardState } from '../model/ops.ts'
import { savedTimeline, type SavedVersions } from '../model/savedVersions.ts'
import { VAULT_HEADER, type HistoryLine } from '../persistence/vaultApi.ts'
import type { RequestBoard } from './RequestCards.tsx'

/** null is the open board, a string is a waiting proposal, a number is a saved change. */
export type ViewKey = null | string | number

export const savedBy = ({ author }: HistoryLine) => {
  switch (author.kind) {
    case 'person': return author.device ? 'You on ' + author.device : 'You'
    case 'agent': return author.name
    case 'yuriful': return author.why === 'import' ? 'Imported board' : 'Board copied'
    case 'unrecorded': return 'Author unknown'
  }
}

/** Use the bytes already in the tab first. Older saves can contain pictures
 * whose last card has since been removed. Fetch just those, a few at a time. */
async function earlierPictures(board: BoardState, files: Map<string, string | null>, assets: VersionAssets, headers: Headers, signal: AbortSignal): Promise<VersionAssets> {
  const missing = new Set<string>()
  for (const item of board.objects) {
    if (item.type === 'image' && files.get(item.assetId) && !assets.getImage(item.assetId)) missing.add(item.assetId)
  }
  const bytes = new Map<string, Blob>()
  const ids = missing.values()
  async function read() {
    for (const id of ids) {
      signal.throwIfAborted()
      const local = assets.bytes(id)
      if (local) { bytes.set(id, local); continue }
      try {
        const response = await fetch('/api/assets/' + encodeURIComponent(files.get(id)!), { headers, signal })
        if (response.ok) bytes.set(id, await response.blob())
      } catch {
        signal.throwIfAborted() // a missing picture still leaves the rest of the board
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(missing.size, 4) }, read))
  return { getImage: assets.getImage, bytes: id => bytes.get(id) ?? assets.bytes(id) }
}

/** One snapshot per visit. Neither pane borrows the other pane's changes.
 * Thumbnails and full pictures share the exact same proposed board. */
export function versionViews(editor: Editor, { file, id, vault }: RequestBoard) {
  const base = editor.versionBoard()
  const appearance = editor.getState().appearance
  const assets = editor.versionAssets()
  const headers = new Headers(vault ? { [VAULT_HEADER]: vault } : {})
  const proposed = new Map<string, Promise<ProposalVersion | null>>()
  let saved: { entries: HistoryLine[]; at: (index: number) => BoardState; files: Map<string, string | null> } | undefined

  async function history(signal: AbortSignal) {
    if (saved) return saved.entries
    const response = await fetch('/api/boards/' + encodeURIComponent(file) + '/versions?id=' + encodeURIComponent(id), {
      headers, signal, cache: 'no-store',
    })
    const data = await response.json() as SavedVersions & { ok: boolean; detail?: string }
    if (!response.ok || !data.ok) throw Error(data.detail || 'Could not open this board’s history.')
    signal.throwIfAborted()
    saved = { entries: data.entries, at: savedTimeline(data.entries), files: new Map(data.images) }
    return data.entries
  }

  async function picture(key: ViewKey, small: boolean, signal: AbortSignal) {
    let preview: ProposalVersion | null = null
    let board: BoardState
    let source = assets
    if (typeof key === 'number') {
      if (!saved) throw Error('The history has not loaded yet.')
      board = saved.at(key)
      source = await earlierPictures(board, saved.files, assets, headers, signal)
    } else {
      if (key !== null) {
        if (!proposed.has(key)) proposed.set(key, editor.previewProposal(key, base))
        preview = await proposed.get(key)!
        if (!preview) throw Error('This proposal is no longer waiting.')
      }
      board = { ...(preview?.plan.result?.board ?? base), appearance }
    }
    signal.throwIfAborted()
    const result = await versionPicture(board, source, small ? 288 : 1920)
    return { ...result, preview, background: board.appearance?.style?.background }
  }

  return { base, history, picture }
}

export type VersionViews = ReturnType<typeof versionViews>
