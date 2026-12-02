import { EDITABLE_RICH_FIELDS, uneditableRichFields } from '../model/textDoc.ts'
import type { RichField } from '../model/textDoc.ts'
import type { BoardDoc, ObjectRecord, StoredAsset } from '../model/types.ts'
import { BoardConflictError, NewerBoardError, StorageBusyError, UnreadableBoardError } from './boardStore.ts'
import type { BoardStore, RevisionToken } from './boardStore.ts'

export type HydrationOutcome =
  /** Nothing stored yet: a genuinely new board. */
  | { kind: 'empty' }
  /**
   * Everything stored was restored; saving may be enabled. `token` identifies the
   * stored revision that was read, and every later write must still match it.
   */
  | { kind: 'restored'; doc: BoardDoc; token: RevisionToken; needsWireFence?: boolean }
  /**
   * The stored board could not be fully restored. The session must be read-only
   * (no edits, no saving, no pruning) so the original document and image bytes are
   * never replaced. `partial` (if any) is only what could be shown; it must never
   * be persisted.
   */
  | { kind: 'blocked'; message: string; partial: BoardDoc | null }

const reason = (e: unknown) => (e instanceof Error && e.message ? e.message : 'unknown error')

export function describeLoadFailure(e: unknown): string {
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
  store: BoardStore,
  decode: (asset: StoredAsset) => Promise<unknown>,
  editable: ReadonlySet<RichField> = EDITABLE_RICH_FIELDS,
): Promise<HydrationOutcome> {
  let loaded
  try {
    loaded = await store.load()
  } catch (e) {
    return { kind: 'blocked', partial: null, message: describeLoadFailure(e) }
  }
  if (!loaded) return { kind: 'empty' }
  if (uneditableRichFields(loaded.doc, editable).size > 0) return { kind: 'blocked', partial: null, message: describeLoadFailure(new NewerBoardError()) }

  const usable: ObjectRecord[] = []
  let failed = 0
  for (const rec of loaded.doc.objects) {
    if (rec.type === 'text') {
      usable.push(rec)
      continue
    }
    const asset = loaded.assets.get(rec.assetId)
    if (!asset) {
      failed++
      continue
    }
    try {
      await decode(asset)
      usable.push(rec)
    } catch {
      failed++
    }
  }

  if (failed > 0) {
    return {
      kind: 'blocked',
      partial: { ...loaded.doc, objects: usable },
      message: `${failed} saved image${failed === 1 ? '' : 's'} could not be loaded. The board is read-only so the original and its images stay exactly as stored.`,
    }
  }
  return { kind: 'restored', doc: loaded.doc, token: loaded.token, ...(loaded.needsWireFence && { needsWireFence: true }) }
}
