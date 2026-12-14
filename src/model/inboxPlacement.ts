import type { InboxItem } from './inbox.ts'
import { blocksOfText, blocksToMarkdown, inlineMarkdown } from './reading/blocksToMarkdown.ts'

/** Only the original card has this id. Duplicate and paste issue fresh ids.
 * A board save therefore records the placement, with no second save to undo. */
export const captureCardId = (id: string) => 'inbox-' + id
export const isCaptureId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id)

/** A capture contains literal words. Only the title of a saved page is a link. */
export function captureMarkdown(item: InboxItem): string {
  if (item.url) return inlineMarkdown([{ text: item.text, url: item.url }])
  return blocksToMarkdown(blocksOfText({ text: item.text }), { headingShift: 0 }).lines.join('\n')
}
