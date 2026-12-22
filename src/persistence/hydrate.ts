import { EDITABLE_RICH_FIELDS, uneditableRichFields } from '../model/textDoc.ts'
import type { RichField } from '../model/textDoc.ts'
import { isVideoMime } from '../model/types.ts'
import type { BoardDoc, ObjectRecord, StoredAsset } from '../model/types.ts'
import { BoardConflictError, NewerBoardError, StorageBusyError, UnreadableBoardError, VaultUnreachableError } from './boardStore.ts'
import type { BoardStore, RevisionToken } from './boardStore.ts'

export type HydrationOutcome =
  /** Nothing stored yet: a genuinely new board. */
  | { kind: 'empty' }
  /**
   * Everything stored was restored; saving may be enabled. `token` identifies the
   * stored revision that was read, and every later write must still match it.
   */
  | { kind: 'restored'; doc: BoardDoc; token: RevisionToken; needsWireFence?: boolean; outdatedPictures?: string[] }
  /**
   * The stored board could not be fully restored. The session must be read-only
   * (no edits, no saving, no pruning) so the original document and image bytes are
   * never replaced. `partial` (if any) is only what could be shown; it must never
   * be persisted.
   */
  | { kind: 'blocked'; message: string; partial: BoardDoc | null }

const reason = (e: unknown) => (e instanceof Error && e.message ? e.message : 'unknown error')

/** Rule 8 of "The tab and the command (2c)": the tab could not reach Yuriful to open the board. */
export const STARTUP_UNREACHABLE_MESSAGE = 'Can’t reach Yuriful. Reload to try again.'

/**
 * Why a board opens read-only. `place` is the vault folder's name when the board is kept in a vault,
 * where the browser's storage is neither the place nor the cause; absent with the browser's own store.
 */
export function describeLoadFailure(e: unknown, place?: string): string {
  if (e instanceof VaultUnreachableError) return STARTUP_UNREACHABLE_MESSAGE
  if (place !== undefined && e instanceof StorageBusyError) return e.message // names the board file another program holds
  if (place !== undefined && !(e instanceof UnreadableBoardError || e instanceof NewerBoardError || e instanceof BoardConflictError)) {
    return `${place} is unavailable (${reason(e)}). The board is read-only because changes could not be saved.`
  }
  if (e instanceof UnreadableBoardError) return 'The saved board could not be read. It is shown read-only so it cannot be overwritten.'
  if (e instanceof NewerBoardError) return 'This board was saved by a newer yuriful. It is read-only here so that nothing in it is lost.'
  if (e instanceof BoardConflictError) return 'This board was changed in another tab. Reload to see the latest version.'
  if (e instanceof StorageBusyError) {
    return 'Storage is held by another yuriful tab, so the board could not be loaded. Close other yuriful tabs, then reload this one.'
  }
  return `Local storage is unavailable (${reason(e)}). The board is read-only because changes could not be saved.`
}

/**
 * Loads the stored board and proves every image in it can be decoded. Fails
 * closed: any unreadable document, storage error, missing asset or undecodable
 * asset yields `blocked`, never a silently reduced board. Loading writes nothing.
 *
 * A board that uses a rich text field this build cannot edit (see `EDITABLE_RICH_FIELDS`)
 * is treated exactly like a database from a newer build: nothing is shown, edited, saved or
 * pruned, because its next save would drop that field. `editable` is the set this build edits (a
 * test passes a smaller one to stand for a build that does not know a field yet).
 */
export async function hydrateBoard(
  store: Pick<BoardStore, 'load'>,
  decode: (asset: StoredAsset) => Promise<unknown>,
  editable: ReadonlySet<RichField> = EDITABLE_RICH_FIELDS,
  place?: string,
): Promise<HydrationOutcome> {
  let loaded
  try {
    loaded = await store.load()
  } catch (e) {
    return { kind: 'blocked', partial: null, message: describeLoadFailure(e, place) }
  }
  if (!loaded) return { kind: 'empty' }
  if (uneditableRichFields(loaded.doc, editable).size > 0) return { kind: 'blocked', partial: null, message: describeLoadFailure(new NewerBoardError(), place) }

  const usable: ObjectRecord[] = []
  let failed = 0
  let videoFailed = false
  /** Whether the asset is there, matches the record's media kind, and `decode` takes it. */
  const loads = async (assetId: string, expect: 'image' | 'video'): Promise<boolean> => {
    const asset = loaded.assets.get(assetId)
    if (!asset) return false
    if (expect === 'video' ? !isVideoMime(asset.type) : isVideoMime(asset.type)) return false
    try {
      await decode(asset)
      return true
    } catch {
      return false
    }
  }
  for (const rec of loaded.doc.objects) {
    if (rec.type === 'text') {
      usable.push(rec)
      continue
    }
    // A video needs its video file and, when it has one, its poster image. Its keyframes are for agents
    // and are never decoded here, but each must be a present non-video asset so the board remains savable.
    const ok =
      (await loads(rec.assetId, rec.type)) &&
      (rec.type !== 'video' ||
        ((rec.posterAssetId === undefined || (await loads(rec.posterAssetId, 'image'))) &&
          (rec.keyframeAssetIds ?? []).every((id) => {
            const kf = loaded.assets.get(id)
            return kf !== undefined && !isVideoMime(kf.type)
          })))
    if (ok) usable.push(rec)
    else {
      failed++
      if (rec.type === 'video') videoFailed = true
    }
  }

  if (failed > 0) {
    const plural = failed === 1 ? '' : 's'
    return {
      kind: 'blocked',
      partial: { ...loaded.doc, objects: usable },
      message: videoFailed
        ? `${failed} saved media item${plural} could not be loaded. The board is read-only so the original and its media stay exactly as stored.`
        : `${failed} saved image${plural} could not be loaded. The board is read-only so the original and its images stay exactly as stored.`,
    }
  }
  return { kind: 'restored', doc: loaded.doc, token: loaded.token, ...(loaded.needsWireFence && { needsWireFence: true }), ...(loaded.outdatedPictures && { outdatedPictures: loaded.outdatedPictures }) }
}
