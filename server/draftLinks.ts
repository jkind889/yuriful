/// <reference types="node" />
/**
 * What a draft says of other proposals: the ones it replaces, the rows it takes over from them and the request it
 * is for. For a row taken over an agent names a waiting addition by proposal and number,
 * and everything about it comes from that proposal's own file: words, style, assets, sizes and the Stash capture
 * it places. What comes out is an ordinary draft, read by `readDraft` like any other, so nothing of this form is
 * ever stored.
 */
import path from 'node:path'
import { isLibraryFontId } from '../src/model/fontLibrary.ts'
import { activeOf, placementRows } from '../src/model/proposals/index.ts'
import type { DraftChange, DraftImage, DraftVideo, Place, Proposal, ProposalCapture, ProposalItem, ReuseChange } from '../src/model/proposals/index.ts'
import { isAddition } from '../src/model/proposals/shared.ts'
import { findImageFiles } from '../src/model/vaultNames.ts'
import type { ProposalRefusal } from '../src/persistence/vaultApi.ts'
import type { RenderProposalRequest } from '../src/render/protocol.ts'
import { listNames } from './files.ts'
import { readSafeNoteFile, realNotesFolder } from './notes.ts'
import { replaceRefusal } from './proposals.ts'
import type { Collection } from './proposals.ts'
import { readBoardRequests } from './requests.ts'

export interface Expansion {
  changes: DraftChange[]
  /** The media of the rows taken over, by the stand-in file name their change carries. */
  images: Record<string, DraftImage>
  videos: Record<string, DraftVideo>
  captures: ProposalCapture[]
  /** The changes whose words are kept as typed. */
  literalRows: Set<number>
  /** The rows taken over as they are stored, for the fingerprint of the exact changes. */
  rows: ProposalItem[]
}

const quoted = (s: string) => `“${s}”`
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
export const isReuse = (change: unknown): change is ReuseChange => isObj(change) && change.kind === 'reuse'

const FIELDS = ['kind', 'proposal', 'n', 'name', 'place']

/** The Stash capture row `n` of `p` places. */
export function captureOf(p: Proposal, n: number): ProposalCapture | undefined {
  if (p.inbox !== undefined && p.items[0]?.n === n) return { n, id: p.inbox, ...(p.literalCapture && { literal: true as const }) }
  return p.captures?.find((c) => c.n === n)
}

/** `changes` with every `reuse` made an ordinary addition, or a sentence for each that cannot be. */
export function expandReuse(changes: readonly unknown[], supersedes: readonly string[] | undefined, proposals: readonly Proposal[]): ({ ok: true } & Expansion) | { ok: false; refusals: string[] } {
  const out: Expansion = { changes: [], images: {}, videos: {}, captures: [], literalRows: new Set(), rows: [] }
  const refusals: string[] = []
  const supersedeSet = supersedes ? new Set(supersedes) : undefined
  const byId = supersedeSet ? new Map(proposals.map((p) => [p.id, p])) : undefined
  /** The name each row taken over has in this draft, by proposal and number. */
  const names = new Map<string, string | undefined>()
  changes.forEach((change, i) => {
    if (!isReuse(change)) return void out.changes.push(change as DraftChange)
    const n = i + 1
    const refuse = (why: string) => {
      refusals.push(`Change ${n}: ${why}`)
      out.changes.push(change as unknown as DraftChange)
    }
    const extra = Object.keys(change).find((k) => !FIELDS.includes(k))
    if (extra !== undefined) return refuse(`${quoted(extra)} is not a field of reuse.`)
    if (!supersedeSet?.has(change.proposal)) return refuse('reuse takes a row of a proposal named in “supersedes”.')
    const from = byId!.get(change.proposal)
    const item = from?.items.find((r) => r.n === change.n)
    if (!from || !item) return refuse(`proposal ${change.proposal} has no change ${JSON.stringify(change.n)}.`)
    if (item.outcome || !isAddition(item)) return refuse(`change ${item.n} of proposal ${from.id} is not a waiting frame, text, picture or video.`)
    const key = `${from.id} ${item.n}`
    if (names.has(key)) return refuse(`change ${item.n} of proposal ${from.id} is already in this draft.`)

    // A place naming another row of the same proposal follows that row under the name it has here.
    let lost: string | undefined
    const here = (ref: string) => {
      if (!ref.startsWith('#')) return ref
      const row = from.items.find((r) => isAddition(r) && r.name === ref.slice(1))
      const name = row && names.get(`${from.id} ${row.n}`)
      if (name === undefined) lost = ref
      return `#${name ?? ''}`
    }
    let place = change.place
    if (place === undefined && item.place) {
      const p = item.place
      place = ('in' in p ? { in: here(p.in), ...('after' in p && p.after !== undefined && { after: here(p.after) }) } : 'below' in p ? { below: here(p.below) } : { beside: here(p.beside) }) as Place
      if (lost !== undefined) return refuse(`it is placed by ${quoted(lost)} of proposal ${from.id}, which is not in this draft before it. Give it a place.`)
    }
    const name = change.name ?? item.name
    names.set(key, name)
    const common = { ...(place !== undefined && { place }), ...(name !== undefined && { name }) }

    const file = `proposal ${from.id} change ${item.n}`
    switch (item.kind) {
      case 'add-image':
        out.images[file] = { asset: item.asset, width: item.sourceWidth, height: item.sourceHeight }
        out.changes.push({ kind: 'add-image', file, ...(item.caption !== undefined && { caption: item.caption }), ...common })
        break
      case 'add-video': {
        const { asset, posterAsset, keyframeAssets, sourceWidth: width, sourceHeight: height, durationSec, posterTimeSec } = item
        out.videos[file] = { asset, posterAsset, keyframeAssets, width, height, durationSec, posterTimeSec }
        out.changes.push({ kind: 'add-video', file, ...(item.caption !== undefined && { caption: item.caption }), ...common })
        break
      }
      default: {
        const own: Record<string, unknown> = { ...item }
        for (const k of ['n', 'outcome', 'labels', 'place', 'name', 'fontName', ...(change.place === undefined ? [] : ['left', 'top'])]) delete own[k]
        out.changes.push({ ...own, ...common } as unknown as DraftChange)
      }
    }
    const capture = captureOf(from, item.n)
    if (capture) {
      const twice = out.captures.find((c) => c.id === capture.id)
      if (twice) refusals.push(`Change ${n}: the same Stash capture is already placed by change ${twice.n}.`)
      else out.captures.push({ ...capture, n })
      if (capture.literal) out.literalRows.add(n)
    }
    out.rows.push(item)
  })
  return refusals.length > 0 ? { ok: false, refusals } : { ok: true, ...out }
}

/** A draft with everything it says of other proposals looked up. */
export interface LinkedDraft extends Expansion {
  /** The request it is for: as given, or the one all it replaces are for. */
  request?: string
  /** The other proposals that wait, without the ones it replaces: what it is placed clear of. */
  others: Proposal[]
}

type LinkRefusal = Extract<ProposalRefusal, { detail: string; error: string }> | { ok: false; error: 'invalid-draft'; refusals: string[] }

/**
 * What a draft for the board `boardId` replaces, takes over and is for, checked against the board's proposals as
 * they are in `all`. The preview and the publication both go through this, so they agree. Writes nothing.
 */
export function linkDraft(
  folder: string, boardId: string, draft: { changes: readonly unknown[]; supersedes?: readonly string[]; request?: string },
  all: Collection, open?: ReadonlySet<string>,
): { ok: true; linked: LinkedDraft } | { ok: false; refused: LinkRefusal } {
  const { changes, supersedes } = draft
  const bad = (detail: string) => ({ ok: false as const, refused: { ok: false as const, error: 'bad-request' as const, detail } })
  if ((supersedes || draft.request !== undefined) && changes.length === 0) return bad('Give the changes that go with “supersedes” or “request”.')
  const refused = supersedes && replaceRefusal(all, supersedes, open)
  if (refused) return { ok: false, refused }

  const supersedeSet = supersedes ? new Set(supersedes) : undefined
  const replaced = supersedeSet ? all.proposals.filter((p) => supersedeSet.has(p.id)) : []
  const theirs = new Set(replaced.map((p) => p.request))
  const named = [...theirs].filter((r) => r !== undefined)
  if (named.length > 1) return bad('The proposals to replace are for different requests. Combine the ones for each request on their own.')
  if (named.length === 1 && draft.request !== undefined && draft.request !== named[0]) return bad(`The proposals to replace are for request ${named[0]}. Name that one, or leave “request” out.`)
  if (named.length === 1 && theirs.size > 1 && draft.request === undefined) return bad(`Only some of the proposals to replace are for request ${named[0]}. Give it as “request” if the combined one is for it.`)
  const request = draft.request ?? named[0]
  if (request !== undefined && request !== named[0]) {
    const card = readBoardRequests(folder, boardId).find((c) => c.id === request)
    if (!card || card.question) return bad(`This board has no request ${request}.`)
    if (card.answer) return bad(`Request ${request} is already answered.`)
  }

  const expanded = expandReuse(changes, supersedes, all.proposals)
  if (!expanded.ok) return { ok: false, refused: { ok: false, error: 'invalid-draft', refusals: expanded.refusals } }
  const { images, videos, captures, literalRows, rows } = expanded
  return {
    ok: true,
    linked: { changes: expanded.changes, images, videos, captures, literalRows, rows, ...(request !== undefined && { request }), others: activeOf(all.proposals).filter((p) => !supersedeSet?.has(p.id)) },
  }
}

/** What a renderer needs to place a proposal clear of `others` and to draw the media `items` take from the vault. */
export function renderLinks(folder: string, others: readonly Proposal[], items: readonly ProposalItem[] = []): Pick<RenderProposalRequest, 'waiting' | 'noteWords' | 'fontIds' | 'assetUrls'> {
  const notes = realNotesFolder(folder)
  const noteWords: Record<string, string> = Object.create(null)
  const fontIds = new Set<string>()
  const waiting = others.filter((p) => placementRows(p).length > 0)
  for (const item of [...waiting.flatMap(placementRows), ...items]) {
    if (item.kind !== 'add-text') continue
    if (isLibraryFontId(item.font)) fontIds.add(item.font)
    const words = item.note !== undefined && notes !== null ? readSafeNoteFile(notes, item.note) : null
    if (words !== null) noteWords[item.note!] = words
  }
  const stills = items.flatMap((item) => (item.kind === 'add-image' ? [item.asset] : item.kind === 'add-video' ? [item.posterAsset] : []))
  const assetUrls: Record<string, string> = Object.create(null)
  for (const [id, name] of stills.length > 0 ? findImageFiles(new Set(stills), listNames(path.join(folder, 'assets'))) : []) if (name) assetUrls[id] = `/api/assets/${encodeURIComponent(name)}`
  return { ...(waiting.length > 0 && { waiting }), noteWords, fontIds: [...fontIds], assetUrls }
}
