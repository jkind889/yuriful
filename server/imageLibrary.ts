import path from 'node:path'
import fs from 'node:fs'
import { findImageFiles, imageNameOfFile, imageTypeOfFileName } from '../src/model/vaultNames.ts'
import { referencedAssetIds } from '../src/model/doc.ts'
import { ensureCompanion, readCompanion, updateCompanion } from './imageCompanion.ts'
import { readableBoards } from './readingFolder.ts'
import { listNames } from './files.ts'
import { embedding, model, similarity, thumbnail } from './vision.ts'
import { captureCatalogue } from './inbox.ts'
import { holds, LEASE_MS, leasesOf } from './imageLeases.ts'
import type { Vault } from './vault.ts'

/** Where the agent tools look: pictures on saved boards, captures waiting in Stash, or both. */
export type ImageScope = 'boards' | 'stash' | 'all'

/** `file` and `item` are empty for a picture that is only in Stash. */
export interface Reference {
  /** The Stash capture that waits with this picture. */
  capture?: string
  video?: { durationSec?: number; stills: { label: string; file: string }[] }
  file: string
  title: string
  item: string
  asset: string
  name: string
  description: string
  seed?: string
}

// Only pictures still on a readable board. An upload from a rejected
// proposal, a deleted board or a previous Undo state is not a reference.
async function references(folder: string) {
  const boards = await readableBoards(folder)
  const names = listNames(path.join(folder, 'assets'))
  const seen = new Map<string, Reference>()
  for (const board of boards) {
    const files = findImageFiles(referencedAssetIds(board.doc.objects), names)
    for (const obj of board.doc.objects) {
      if (obj.type === 'text') continue
      const name = files.get(obj.assetId)
      const video = obj.type === 'video'
      if (!name || !imageTypeOfFileName(name).startsWith(video ? 'video/' : 'image/')) continue
      const stills: { label: string; file: string }[] = []
      if (video) {
        const add = (id: string, label: string) => {
          const file = files.get(id)
          if (file && imageTypeOfFileName(file).startsWith('image/') && fs.lstatSync(path.join(folder, 'assets', file), { throwIfNoEntry: false })?.isFile()) {
            stills.push({ label, file })
          }
        }
        if (obj.posterAssetId) add(obj.posterAssetId, 'Poster')
        obj.keyframeAssetIds?.forEach((id, i) => add(id, 'Frame ' + (i + 1)))
      }
      const known = seen.get(obj.assetId)
      if (known && (!known.video || known.video.stills.length >= stills.length)) {
        if (!known.description && obj.agentDescription) known.description = known.seed = obj.agentDescription
        continue
      }
      const info = readCompanion(folder, name)
      seen.set(obj.assetId, { file: board.file, title: board.doc.title, item: obj.id, asset: obj.assetId, name,
        description: info.owner || info.agent || known?.description || obj.agentDescription || '', seed:known?.seed || obj.agentDescription,
        ...(video && { video: { stills, durationSec: obj.durationSec } }) })
    }
  }
  return seen
}

/** `all` and the pictures of the captures that wait in Stash. One on a board too stays that board's, with its capture named. */
async function withStash(vault: Vault, all: Map<string, Reference>, scope: ImageScope) {
  const { items } = await captureCatalogue(vault).catch((e: unknown) => {
    // An unreadable Stash is no reason to refuse work on the boards.
    if (scope !== 'boards') throw e
    return { items: [] }
  })
  const names = items.length ? listNames(path.join(vault.folder, 'assets')) : []
  const wantedIds = new Set<string>()
  for (const { image, video } of items) {
    const asset = image?.asset ?? video?.asset
    if (!asset || all.has(asset)) continue
    wantedIds.add(asset)
    if (video?.posterAsset) {
      wantedIds.add(video.posterAsset)
      for (const kf of video.keyframeAssets ?? []) wantedIds.add(kf)
    }
  }
  const files = wantedIds.size ? findImageFiles(wantedIds, names) : new Map<string, string | null>()
  const isFile = (name: string) => fs.lstatSync(path.join(vault.folder, 'assets', name), { throwIfNoEntry: false })?.isFile()
  for (const { id, image, video } of items) {
    const asset = image?.asset ?? video?.asset
    if (!asset) continue
    const known = all.get(asset)
    if (known) {
      known.capture = id
      continue
    }
    const name = files.get(asset)
    if (!name || !imageTypeOfFileName(name).startsWith(video ? 'video/' : 'image/')) continue
    const stills = !video?.posterAsset ? [] : [video.posterAsset, ...video.keyframeAssets ?? []].flatMap((still, i) => {
      const file = files.get(still)
      return file && imageTypeOfFileName(file).startsWith('image/') && isFile(file) ? [{ label: i ? 'Frame ' + i : 'Poster', file }] : []
    })
    const info = readCompanion(vault.folder, name)
    all.set(asset, { file: '', title: 'Stash', item: '', capture: id, asset, name, description: info.owner || info.agent,
      ...(video && { video: { stills, durationSec: video.durationSec } }) })
  }
  return all
}

const inScope = (r: Reference, scope: ImageScope) => scope === 'all' || (scope === 'stash' ? r.capture !== undefined : r.file !== '')

function scopeOf(input: Record<string, unknown>): ImageScope {
  const { scope = 'boards' } = input
  if (scope !== 'boards' && scope !== 'stash' && scope !== 'all') throw Error('The scope is “boards”, “stash” or “all”.')
  return scope
}

export interface ImageMatch {
  capture?: string
  file:string; title:string; asset:string; item:string; description:string; score:number; thumbnail:string
}

async function matches(folder: string, all: Map<string, Reference>, ref: Reference, withPictures: boolean, closed: () => boolean, scope: ImageScope) {
  await model()
  const query = await embedding(folder, ref.name)
  const ranked: ImageMatch[] = []
  let skipped = 0
  for (const r of all.values()) {
    if (closed()) throw Error('Search stopped.')
    if (r.video || r.asset === ref.asset || r.name === ref.name || !inScope(r, scope)) continue
    try {
      const score = similarity(query, await embedding(folder, r.name))
      ranked.push({...(r.capture && {capture:r.capture}), file:r.file, title:r.title, item:r.item, asset:r.asset, description:r.description || imageNameOfFile(r.name), score, thumbnail:''})
    } catch { skipped++ }
  }
  ranked.sort((a,b) => b.score - a.score)
  const found = ranked.slice(0, 12)
  if (withPictures) {
    for (const hit of found) {
      if (closed()) break
      hit.thumbnail = await thumbnail(path.join(folder,'assets',all.get(hit.asset)!.name)).catch(() => '')
    }
  }
  return { matches:found, skipped }
}

// Claiming is synchronous once the catalogue has been read.
export async function imageAction(vault: Vault, action: string, input: Record<string, unknown>, agent: string | null, closed: () => boolean) {
  const folder = vault.folder
  const saved = await references(folder)
  // The app itself asks only about pictures on boards.
  const scope = scopeOf(input)
  const all = agent ? await withStash(vault, saved, scope) : saved
  const leases = leasesOf(vault)
  const run = typeof input.run === 'string' && input.run ? input.run : undefined
  if (action === 'list' || action === 'claim') {
    if (!agent) throw Error('Connect an agent to take a batch.')
    const waiting = [...all.values()].filter(r => inScope(r, scope) && !r.description && (!r.video || r.video.stills.length > 0) && fs.lstatSync(path.join(folder,'assets',r.name), {throwIfNoEntry:false})?.isFile())
    const available = waiting.filter(r => !leases.has(r.asset))
    if (action === 'list') return { waiting:waiting.length, available:available.length }
    const limit = input.limit === undefined ? 5 : input.limit
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 10) throw Error('Choose 1 to 10 images.')
    const batch = available.slice(0, limit)
    for (const r of batch) leases.set(r.asset, {agent, ...(run && {run}), until: Date.now() + LEASE_MS})
    return { batch }
  }
  const ref = typeof input.asset === 'string' && all.get(input.asset)
  if (!ref) throw Error(agent ? 'No picture on a board or in Stash has this asset.' : 'Save this picture to a board first.')
  if (ref.video && action !== 'describe') throw Error('Choose a picture.')
  if (action === 'similar') return matches(folder, all, ref, !agent, closed, scope)
  const source = imageNameOfFile(ref.name)
  if (action === 'describe') {
    const unclaimed = 'Claim this picture first. Claims last 15 minutes.'
    const lease = leases.get(ref.asset)
    if (!agent || !holds(lease, agent, run)) throw Error(unclaimed)
    if (typeof input.description !== 'string' || !input.description.trim() || input.description.length > 2000) throw Error('Give a description of up to 2,000 characters.')
    const before = readCompanion(folder, ref.name).revision
    if (ref.video && ref.description) throw Error('This video already has a description.')
    if (!ref.video) await ensureCompanion(folder,ref.name,source,ref.seed)
    // The colours above can take a while. The claim can run out, or the owner describe the picture, in the meantime.
    await updateCompanion(folder, ref.name, { agent: input.description, check: ({ revision }) => {
      if (leasesOf(vault).get(ref.asset) !== lease) throw Error(unclaimed)
      if (revision !== before) throw Error('The owner is describing this picture right now. Read it again before adding yours.')
    } })
    leases.delete(ref.asset)
    vault.refreshPicture(ref.asset)
    return {}
  }
  if (agent || action !== 'details') throw Error('Open Image details in Yuriful.')
  if (input.look === true) {
    // The phone view reads what is known and makes no file.
    const known = readCompanion(folder, ref.name)
    return { details: { ...known, source: known.source || source, agent: known.agent || (ref.seed ?? '') } }
  }
  const details = await ensureCompanion(folder,ref.name,source,ref.seed)
  if (!('owner' in input)) return {details}
  if (typeof input.owner !== 'string' || input.owner.length > 2000 || typeof input.revision !== 'string') throw Error('Give a description of up to 2,000 characters.')
  const changed = await updateCompanion(folder,ref.name,{owner:input.owner,revision:input.revision})
  vault.refreshPicture(ref.asset)
  return {details:changed}
}
