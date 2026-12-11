/**
 * What a row of a proposal says (agent canvas Slice 7, T56): the one sentence an agent reads for it in
 * `list_proposals` and the person reads in the Proposals panel, and the words it proposes. Moved here
 * from `server/agentProposals.ts` in Step 7d, unchanged, so the two read the same words.
 */
import { escapeWords } from '../reading/blocksToMarkdown.ts'
import { anchorId } from '../vaultNames.ts'
import type { Place, ProposalItem } from './types.ts'

/** A thing an item refers to: its name as the proposal kept it (T1), a `#name` of this proposal as written, else its anchor. */
const nameIn = (item: ProposalItem, ref: string): string => item.labels?.[ref] ?? (ref.startsWith('#') ? ref : `^${anchorId(ref)}`)

function placeWords(item: ProposalItem, place: Place | undefined): string {
  if (place === undefined) return ' wherever it fits'
  if ('in' in place) return ` in ${nameIn(item, place.in)}${place.after === undefined ? '' : `, after ${nameIn(item, place.after)}`}`
  if ('below' in place) return ` below ${nameIn(item, place.below)}`
  return ` beside ${nameIn(item, place.beside)}`
}

/** One line saying what an item does. */
export function itemWords(item: ProposalItem): string {
  switch (item.kind) {
    case 'add-text':
      return item.note !== undefined ? `adds a card of notes/${item.note}${placeWords(item, item.place)}` : `adds a text${placeWords(item, item.place)}`
    case 'add-image':
      return `adds an image${item.caption !== undefined ? ' with a caption' : ''}${placeWords(item, item.place)}`
    case 'add-frame':
      return `adds the frame “${escapeWords(item.title)}”${placeWords(item, item.place)}`
    case 'add-wire':
      return `joins ${nameIn(item, item.from)} to ${nameIn(item, item.to)} with a wire${item.arrow ? ' that ends in an arrow' : ''}`
    case 'move':
      return `moves ${item.items.map((id) => nameIn(item, id)).join(', ')}${placeWords(item, item.place)}`
    case 'resize':
      return item.times !== undefined ? `resizes ${nameIn(item, item.item)} to ${item.times} times its size` : `resizes ${nameIn(item, item.item)} to ${item.width} wide`
    case 'words':
      return `changes the words of ${nameIn(item, item.item)}`
    case 'delete':
      return `deletes ${nameIn(item, item.item)}`
    case 'caption':
      return `changes the caption of ${nameIn(item, item.image)}`
  }
}

/** The words an item proposes, when it proposes any, shown as text and never as anything else (A35). */
export function proposedWords(item: ProposalItem): string | undefined {
  if (item.kind === 'add-text') return item.words
  if (item.kind === 'add-image') return item.caption
  if (item.kind === 'words' || item.kind === 'caption') return item.words
  return undefined
}
