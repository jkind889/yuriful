/**
 * What a row of a proposal says (agent canvas Slice 7, T56): the one sentence an agent reads for it in
 * `list_proposals` and the person reads in the Proposals panel, and the words it proposes. Moved here
 * from `server/agentProposals.ts` in Step 7d, unchanged, so the two read the same words.
 */
import { escapeWords } from '../reading/blocksToMarkdown.ts'
import { anchorId } from '../vaultNames.ts'
import { additionNamed } from './shared.ts'
import type { AddFrameItem, AddTextItem, Place, Proposal, ProposalItem } from './types.ts'

/** How a sentence writes a `#name` of its own proposal: as written, for the agent (T56). */
const asWritten = (ref: string): string => ref

/**
 * T67: the panel's way of writing a `#name` of `proposal`: `change N`, N being the row that adds it. A name
 * no row adds (which a stored proposal does not hold) stays as written.
 */
export function changeRefs(proposal: Proposal): (ref: string) => string {
  return (ref) => {
    const adds = additionNamed(proposal, ref)
    return adds ? `change ${adds.n}` : ref
  }
}

type Hash = (ref: string) => string

/** A thing an item refers to: its name as the proposal kept it (T1), a `#name` of this proposal written by `hash`, else its anchor. */
const nameIn = (item: ProposalItem, ref: string, hash: Hash): string => item.labels?.[ref] ?? (ref.startsWith('#') ? hash(ref) : `^${anchorId(ref)}`)

function placeWords(item: ProposalItem, place: Place | undefined, hash: Hash): string {
  if (place === undefined) return ' wherever it fits'
  if ('in' in place) return ` in ${nameIn(item, place.in, hash)}${place.after === undefined ? '' : `, after ${nameIn(item, place.after, hash)}`}`
  if ('below' in place) return ` below ${nameIn(item, place.below, hash)}`
  return ` beside ${nameIn(item, place.beside, hash)}`
}

function additionWords(item: AddFrameItem | AddTextItem, hash: Hash): string {
  const at = item.left !== undefined && item.top !== undefined ? ` at (${item.left}, ${item.top})` : ''
  const where = at && !item.place ? at : at + placeWords(item, item.place, hash)
  const details: string[] = []
  if (item.kind === 'add-frame') {
    if (item.layout) details.push(`${item.layout} layout`)
    if (item.columns) details.push(`${item.columns} ${item.columns === 1 ? 'column' : 'columns'}`)
    if (item.fill) details.push(`${item.fill} fill`)
    return `adds the frame “${escapeWords(item.title)}”${where}${details.length ? ', ' + details.join(', ') : ''}`
  }
  if (item.width) details.push(`${item.width} wide`)
  if (item.font) details.push(`font ${escapeWords(item.fontName ?? item.font)}`)
  if (item.fontSize) details.push(`size ${item.fontSize}`)
  if (item.color) details.push(`color ${item.color}`)
  if (item.align) details.push(`align ${item.align}`)
  if (item.background) details.push(`${item.background} background`)
  if (item.surface) details.push(item.surface === 'bare' ? 'bare text' : 'on paper')
  const what = item.note === undefined ? 'text' : `the note “notes/${at || details.length ? escapeWords(item.note) : item.note}”`
  return `adds ${what}${where}${details.length ? ', ' + details.join(', ') : ''}`
}

/**
 * One line saying what an item does. `hash` writes a `#name` of the item's own proposal: as written by
 * default (what an agent reads, T56); the panel passes `changeRefs(proposal)` (T67).
 */
export function itemWords(item: ProposalItem, hash: Hash = asWritten): string {
  const name = (ref: string) => nameIn(item, ref, hash)
  const place = (p: Place | undefined) => placeWords(item, p, hash)
  switch (item.kind) {
    case 'add-text':
    case 'add-frame':
      return additionWords(item, hash)
    case 'add-image':
      return `adds an image${item.caption !== undefined ? ' with a caption' : ''}${place(item.place)}`
    case 'add-video':
      return `adds a video${item.caption !== undefined ? ' with a caption' : ''}${place(item.place)}`
    case 'add-wire':
      return `joins ${name(item.from)} to ${name(item.to)} with a wire${item.arrow ? ' that ends in an arrow' : ''}`
    case 'move':
      return `moves ${item.items.map(name).join(', ')}${place(item.place)}`
    case 'resize':
      return item.times !== undefined ? `resizes ${name(item.item)} to ${item.times} times its size` : `resizes ${name(item.item)} to ${item.width} wide`
    case 'style': {
      const changes = Object.entries(item.style).map(([key, value]) => {
        if (key === 'font') return `font ${escapeWords(item.fontName ?? String(value))}`
        if (key === 'fontSize') return `size ${value}`
        if (key === 'surface') return value === 'card' ? 'paper' : 'bare text'
        if (key === 'align') return `align ${value}`
        return `${key} ${value}`
      })
      return `styles ${name(item.item)} with ${changes.join(', ')}`
    }
    case 'words':
      return `changes the words of ${name(item.item)}`
    case 'delete':
      return `deletes ${name(item.item)}`
    case 'caption':
      return `changes the caption of ${name(item.image)}`
  }
}

/** The words an item proposes, when it proposes any, shown as text and never as anything else (A35). */
export function proposedWords(item: ProposalItem): string | undefined {
  if (item.kind === 'add-text') return item.words
  if (item.kind === 'add-image' || item.kind === 'add-video') return item.caption
  if (item.kind === 'words' || item.kind === 'caption') return item.words
  return undefined
}
